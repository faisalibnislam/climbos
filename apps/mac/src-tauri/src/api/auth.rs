//! Who a climbos:// request is from (the caller), for row-level security through `db::as_role`.
//!
//! The interface on climbos:// sends no session of its own (apps/web/src/desktop/data/client.ts: the publishable key
//! as its Authorization header), and the engine answered every request as the person signed in on this Mac
//! (`personCaller` in window-main.ts). So:
//!
//! 1. A Bearer token that is a session JWT (ES256, signed with the key in `<data>/auth-key.json` that the window's
//!    auth-core.ts made, issuer "climbos-local", audience "authenticated", not expired) for the person signed in
//!    here: authenticated, with the token's claims (gateway.ts `who` with `sessionAllowed`).
//! 2. Otherwise the person signed in here: authenticated with `{ sub, email, role, aud }`.
//! 3. Nobody signed in: anon.
//!
//! Who is signed in: the window's `user` bridge event (background.rs `bridge_event`) keeps it current; before the
//! first event it is `climbos_local.settings.local_user`, where the window keeps it. When the Rust runtime runs the
//! team (native-sync), its signed-in person is the answer.

use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use ring::signature::{UnparsedPublicKey, ECDSA_P256_SHA256_FIXED};
use serde_json::{json, Value};

use super::{ApiError, Ctx};
use crate::db::Role;

/// The issuer auth-core.ts signs with (runtime.ts `LocalAuthCore.openWith(…, "climbos-local")`).
pub const ISSUER: &str = "climbos-local";

/// Who a request runs as: its role and JWT claims (`request.jwt.claims`).
#[derive(Debug, Clone, PartialEq)]
pub struct Caller {
    pub role: Role,
    pub claims: Value,
}

impl Caller {
    pub fn anon() -> Caller {
        Caller { role: Role::Anon, claims: json!({ "role": "anon" }) }
    }

    pub fn service() -> Caller {
        Caller { role: Role::ServiceRole, claims: json!({ "role": "service_role" }) }
    }

    /// The person as the engine's `personCaller` made them.
    pub fn person(p: &Person) -> Caller {
        Caller { role: Role::Authenticated, claims: json!({ "sub": p.id, "email": p.email, "role": "authenticated", "aud": "authenticated" }) }
    }

    pub fn sub(&self) -> Option<&str> {
        self.claims.get("sub").and_then(Value::as_str).filter(|s| !s.is_empty())
    }

    pub fn email(&self) -> Option<&str> {
        self.claims.get("email").and_then(Value::as_str)
    }

    /// The signed-in person's id, or 401 "Sign in first." (every engine endpoint's first check).
    pub fn signed_in(&self) -> Result<&str, ApiError> {
        match (self.role, self.sub()) {
            (Role::Authenticated, Some(sub)) => Ok(sub),
            _ => Err(ApiError::sign_in()),
        }
    }

    /// The display name the models manager logs: user_metadata's name or full_name, else the email.
    pub fn display_name(&self) -> Option<String> {
        let meta = self.claims.get("user_metadata");
        let pick = |k: &str| meta.and_then(|m| m.get(k)).and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string);
        pick("name").or_else(|| pick("full_name")).or_else(|| self.email().map(str::to_string))
    }
}

/// The person signed in on this Mac (window LocalUser).
#[derive(Debug, Clone, PartialEq)]
pub struct Person {
    pub id: String,
    pub email: String,
    pub name: String,
}

impl Person {
    /// From the window's LocalUser JSON (`{ id, email, name }`); None for null or anything else.
    pub fn from_json(v: &Value) -> Option<Person> {
        let id = v.get("id")?.as_str()?.to_string();
        let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
        Some(Person { id, email: s("email"), name: s("name") })
    }
}

/// None: not known yet (read the database); Some(None): nobody signed in.
#[derive(Default)]
pub struct PersonCache(Mutex<Option<Option<Person>>>);

impl PersonCache {
    pub fn set(&self, p: Option<Person>) {
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = Some(p);
    }

    fn get(&self) -> Option<Option<Person>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }
}

/// The window says who is signed in (`{topic: "user", user}` bridge event).
pub fn person_changed(user: &Value) {
    if let Some(ctx) = super::ctx() {
        ctx.person.set(Person::from_json(user));
    }
}

/// Who is signed in on this Mac.
pub async fn person(ctx: &Ctx) -> Result<Option<Person>, ApiError> {
    // The Rust runtime (native-sync), when it runs the team, knows who is signed in.
    if ctx.app.is_some() {
        if let Some(rt) = crate::runtime::get() {
            return Ok(rt.user().map(|u| Person { id: u.id, email: u.email, name: u.name }));
        }
    }
    if let Some(p) = ctx.person.get() {
        return Ok(p);
    }
    let rows = ctx.query("select value from climbos_local.settings where key = 'local_user'", &[]).await?;
    let p = rows.first().and_then(|r| r.get("value")).and_then(Value::as_str).and_then(|s| serde_json::from_str::<Value>(s).ok()).and_then(|v| Person::from_json(&v));
    ctx.person.set(p.clone());
    Ok(p)
}

// ------------------------------------------------------------------------------------------------ the signing key

/// The public half of the session key, once read.
#[derive(Default)]
pub struct KeyCache(Mutex<Option<VerifyKey>>);

#[derive(Clone)]
pub struct VerifyKey {
    pub kid: Option<String>,
    /// The uncompressed P-256 point (0x04 ‖ x ‖ y).
    pub point: Vec<u8>,
}

impl VerifyKey {
    /// From a JWK (auth-key.json holds the private JWK; only x and y are used).
    pub fn from_jwk(jwk: &Value) -> Option<VerifyKey> {
        if jwk.get("kty").and_then(Value::as_str) != Some("EC") || jwk.get("crv").and_then(Value::as_str) != Some("P-256") {
            return None;
        }
        let coord = |k: &str| jwk.get(k).and_then(Value::as_str).and_then(|s| URL_SAFE_NO_PAD.decode(s.trim_end_matches('=')).ok()).filter(|b| b.len() == 32);
        let mut point = vec![4u8];
        point.extend(coord("x")?);
        point.extend(coord("y")?);
        Some(VerifyKey { kid: jwk.get("kid").and_then(Value::as_str).map(str::to_string), point })
    }
}

fn key(ctx: &Ctx) -> Option<VerifyKey> {
    let mut guard = ctx.key.0.lock().unwrap_or_else(|e| e.into_inner());
    if guard.is_none() {
        let text = std::fs::read_to_string(ctx.data_dir.join("auth-key.json")).ok()?;
        *guard = VerifyKey::from_jwk(&serde_json::from_str(&text).ok()?);
    }
    guard.clone()
}

fn now_s() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

fn b64url(s: &str) -> Option<Vec<u8>> {
    URL_SAFE_NO_PAD.decode(s.trim_end_matches('=')).ok()
}

/// Verifies a session JWT as auth-core.ts `verify` (jose's jwtVerify with issuer and audience): ES256 with this key,
/// issuer, audience "authenticated", not expired, not before its time. Its claims, or None.
pub fn verify(token: &str, key: &VerifyKey, now: i64) -> Option<Value> {
    let mut parts = token.split('.');
    let (h, p, s) = (parts.next()?, parts.next()?, parts.next()?);
    if parts.next().is_some() {
        return None;
    }
    let header: Value = serde_json::from_slice(&b64url(h)?).ok()?;
    if header.get("alg").and_then(Value::as_str) != Some("ES256") {
        return None;
    }
    if let (Some(want), Some(got)) = (&key.kid, header.get("kid").and_then(Value::as_str)) {
        if want != got {
            return None;
        }
    }
    let sig = b64url(s)?;
    UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, &key.point).verify(format!("{h}.{p}").as_bytes(), &sig).ok()?;
    let claims: Value = serde_json::from_slice(&b64url(p)?).ok()?;
    if claims.get("iss").and_then(Value::as_str) != Some(ISSUER) {
        return None;
    }
    let aud_ok = match claims.get("aud") {
        Some(Value::String(a)) => a == "authenticated",
        Some(Value::Array(a)) => a.iter().any(|x| x.as_str() == Some("authenticated")),
        _ => false,
    };
    if !aud_ok {
        return None;
    }
    if let Some(exp) = claims.get("exp") {
        if exp.as_f64()? <= now as f64 {
            return None;
        }
    }
    if let Some(nbf) = claims.get("nbf") {
        if nbf.as_f64()? > now as f64 {
            return None;
        }
    }
    claims.is_object().then_some(claims)
}

/// The caller of a climbos:// request (see the module's notes).
pub async fn caller(ctx: &Ctx, authorization: Option<&str>) -> Result<Caller, ApiError> {
    let person = person(ctx).await?;
    let bearer = authorization.map(|a| a.trim()).and_then(|a| a.strip_prefix("Bearer ").or_else(|| a.strip_prefix("bearer "))).map(str::trim).unwrap_or("");
    if bearer.split('.').count() == 3 {
        if let (Some(k), Some(p)) = (key(ctx), &person) {
            if let Some(claims) = verify(bearer, &k, now_s()) {
                if claims.get("sub").and_then(Value::as_str) == Some(p.id.as_str()) {
                    return Ok(Caller { role: Role::Authenticated, claims });
                }
            }
        }
    }
    Ok(person.as_ref().map(Caller::person).unwrap_or_else(Caller::anon))
}

/// Signs a session JWT with a private JWK (tests, and anything that needs to mint a session the window will accept).
pub fn sign(jwk: &Value, claims: &Value) -> Option<String> {
    use ring::rand::SystemRandom;
    use ring::signature::{EcdsaKeyPair, ECDSA_P256_SHA256_FIXED_SIGNING};
    let pubkey = VerifyKey::from_jwk(jwk)?;
    let d = b64url(jwk.get("d")?.as_str()?)?;
    let rng = SystemRandom::new();
    let pair = EcdsaKeyPair::from_private_key_and_public_key(&ECDSA_P256_SHA256_FIXED_SIGNING, &d, &pubkey.point, &rng).ok()?;
    let header = json!({ "alg": "ES256", "kid": pubkey.kid, "typ": "JWT" });
    let input = format!("{}.{}", URL_SAFE_NO_PAD.encode(header.to_string()), URL_SAFE_NO_PAD.encode(claims.to_string()));
    let sig = pair.sign(&rng, input.as_bytes()).ok()?;
    Some(format!("{input}.{}", URL_SAFE_NO_PAD.encode(sig.as_ref())))
}

/// A new private JWK as auth-core.ts writes it (tests).
pub fn new_jwk() -> Value {
    use ring::rand::SystemRandom;
    use ring::signature::{EcdsaKeyPair, KeyPair, ECDSA_P256_SHA256_FIXED_SIGNING};
    let rng = SystemRandom::new();
    let pkcs8 = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &rng).expect("key");
    let pair = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, pkcs8.as_ref(), &rng).expect("key");
    let point = pair.public_key().as_ref();
    // The private scalar sits right after the PKCS#8 prefix ring writes for P-256 (an OCTET STRING of 32 bytes).
    let der = pkcs8.as_ref();
    let at = der.windows(4).position(|w| w == [0x02, 0x01, 0x01, 0x04]).expect("scalar") + 5;
    let d = &der[at..at + 32];
    json!({
        "kty": "EC", "crv": "P-256",
        "x": URL_SAFE_NO_PAD.encode(&point[1..33]), "y": URL_SAFE_NO_PAD.encode(&point[33..65]), "d": URL_SAFE_NO_PAD.encode(d),
        "kid": "test-key", "alg": "ES256", "use": "sig"
    })
}
