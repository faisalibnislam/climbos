//! The local stand-in for Supabase Auth (auth-core.ts): signs ES256 access tokens that supabase-js verifies against
//! our JWKS, refreshes sessions, answers /user. People sign in once on this computer; there's no password or OAuth
//! flow locally. The signing key is `<data>/auth-key.json` (a JWK, the same file the TypeScript side reads and
//! writes); sessions' refresh tokens are in `climbos_local.refresh_tokens`.
//!
//! ECDSA P-256 and the random numbers come from ring (already in the app through rustls).

use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use ring::rand::{SecureRandom, SystemRandom};
use ring::signature::{self, EcdsaKeyPair, KeyPair};
use tokio_postgres::Client;

use super::json::{self, Js};

pub const ACCESS_TTL_S: i64 = 3600;

pub struct Auth {
    issuer: String,
    key: EcdsaKeyPair,
    public_point: Vec<u8>,
    /// The JWK without `d`, in the file's key order.
    public_jwk: Js,
    kid: String,
    rng: SystemRandom,
}

pub fn now_s() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

pub fn b64url(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

/// base64 or base64url, padded or not (team-core.ts's fromBase64).
pub fn from_b64(text: &str) -> Option<Vec<u8>> {
    let s: String = text.chars().filter(|c| !c.is_whitespace()).map(|c| match c {
        '-' => '+',
        '_' => '/',
        c => c,
    }).collect();
    base64::engine::general_purpose::STANDARD_NO_PAD.decode(s.trim_end_matches('=')).ok()
}

pub fn random_bytes(n: usize) -> Vec<u8> {
    let mut b = vec![0u8; n];
    // SystemRandom only fails when the OS has no randomness at all.
    SystemRandom::new().fill(&mut b).expect("system randomness");
    b
}

/// A random version 4 UUID (crypto.randomUUID()).
pub fn random_uuid() -> String {
    let mut b = random_bytes(16);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32])
}

/// ring's PKCS#8 for a P-256 key: a fixed 36-byte prefix, the 32-byte private scalar, 5 bytes, the 65-byte point.
fn split_p256_pkcs8(doc: &[u8]) -> Option<(&[u8], &[u8])> {
    (doc.len() == 138 && doc[68..73] == [0xa1, 0x44, 0x03, 0x42, 0x00] && doc[73] == 0x04).then(|| (&doc[36..68], &doc[73..138]))
}

fn new_jwk() -> Result<String, String> {
    let rng = SystemRandom::new();
    let doc = EcdsaKeyPair::generate_pkcs8(&signature::ECDSA_P256_SHA256_FIXED_SIGNING, &rng).map_err(|_| "Couldn't make a signing key.")?;
    let (d, point) = split_p256_pkcs8(doc.as_ref()).ok_or("Couldn't read the new signing key.")?;
    let jwk = Js::obj()
        .with("kty", Js::str("EC"))
        .with("x", Js::str(b64url(&point[1..33])))
        .with("y", Js::str(b64url(&point[33..65])))
        .with("crv", Js::str("P-256"))
        .with("d", Js::str(b64url(d)))
        .with("kid", Js::str(random_uuid()))
        .with("alg", Js::str("ES256"))
        .with("use", Js::str("sig"));
    Ok(jwk.stringify())
}

impl Auth {
    /// Loads the signing key from `file`, creating it when there's none (only one writer wins: the file is created
    /// exclusively, and whoever loses reads the winner's).
    pub fn open(file: &Path, issuer: &str) -> Result<Auth, String> {
        let text = match std::fs::read_to_string(file) {
            Ok(t) => t,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                let fresh = new_jwk()?;
                match super::write_new(file, &fresh) {
                    Ok(()) => fresh,
                    Err(_) => std::fs::read_to_string(file).map_err(|e| format!("Couldn't read the sign-in key: {e}"))?,
                }
            }
            Err(e) => return Err(format!("Couldn't read the sign-in key: {e}")),
        };
        Self::from_jwk(&text, issuer)
    }

    pub fn from_jwk(text: &str, issuer: &str) -> Result<Auth, String> {
        let mut jwk = json::parse(text).map_err(|_| "The sign-in key file isn't JSON.")?;
        let field = |k: &str| jwk.get(k).and_then(Js::as_str).and_then(from_b64).ok_or(format!("The sign-in key has no {k}."));
        let (d, x, y) = (field("d")?, field("x")?, field("y")?);
        if d.len() != 32 || x.len() != 32 || y.len() != 32 {
            return Err("The sign-in key isn't a P-256 key.".into());
        }
        let mut point = vec![0x04];
        point.extend_from_slice(&x);
        point.extend_from_slice(&y);
        let rng = SystemRandom::new();
        let key = EcdsaKeyPair::from_private_key_and_public_key(&signature::ECDSA_P256_SHA256_FIXED_SIGNING, &d, &point, &rng).map_err(|e| format!("The sign-in key was refused: {e}"))?;
        let kid = jwk.get("kid").and_then(Js::as_str).unwrap_or("").to_string();
        jwk.remove("d");
        Ok(Auth { issuer: issuer.to_string(), public_point: key.public_key().as_ref().to_vec(), key, public_jwk: jwk, kid, rng })
    }

    pub fn jwks(&self) -> Js {
        Js::obj().with("keys", Js::Arr(vec![self.public_jwk.clone()]))
    }

    pub fn sign(&self, payload: &Js) -> Result<String, String> {
        let header = Js::obj().with("alg", Js::str("ES256")).with("kid", Js::str(self.kid.clone())).with("typ", Js::str("JWT"));
        let input = format!("{}.{}", b64url(header.stringify().as_bytes()), b64url(payload.stringify().as_bytes()));
        let sig = self.key.sign(&self.rng, input.as_bytes()).map_err(|_| "Couldn't sign the session.")?;
        Ok(format!("{input}.{}", b64url(sig.as_ref())))
    }

    /// Verifies a bearer token as jose's jwtVerify did (ES256, our key, issuer, audience, expiry); its claims, or None.
    pub fn verify(&self, token: &str) -> Option<Js> {
        let mut parts = token.split('.');
        let (h, p, s) = (parts.next()?, parts.next()?, parts.next()?);
        if parts.next().is_some() {
            return None;
        }
        let header = json::parse(std::str::from_utf8(&URL_SAFE_NO_PAD.decode(h).ok()?).ok()?).ok()?;
        if header.get("alg").and_then(Js::as_str) != Some("ES256") || header.get("crit").is_some() {
            return None;
        }
        let sig = URL_SAFE_NO_PAD.decode(s).ok()?;
        signature::UnparsedPublicKey::new(&signature::ECDSA_P256_SHA256_FIXED, &self.public_point).verify(format!("{h}.{p}").as_bytes(), &sig).ok()?;
        let claims = json::parse(std::str::from_utf8(&URL_SAFE_NO_PAD.decode(p).ok()?).ok()?).ok()?;
        if !matches!(claims, Js::Obj(_)) {
            return None;
        }
        let now = now_s() as f64;
        let num = |k: &str| -> Result<Option<f64>, ()> {
            match claims.get(k) {
                None => Ok(None),
                Some(Js::Num(n)) => Ok(Some(*n)),
                Some(_) => Err(()),
            }
        };
        let iat = num("iat").ok()?;
        let _ = iat;
        if num("exp").ok()?.is_some_and(|exp| exp <= now) {
            return None;
        }
        if num("nbf").ok()?.is_some_and(|nbf| nbf > now) {
            return None;
        }
        if claims.get("iss").and_then(Js::as_str) != Some(self.issuer.as_str()) {
            return None;
        }
        let aud_ok = match claims.get("aud") {
            Some(Js::Str(a)) => a == "authenticated",
            Some(Js::Arr(a)) => a.iter().any(|x| x.as_str() == Some("authenticated")),
            _ => false,
        };
        aud_ok.then_some(claims)
    }

    /// Finds or creates the auth user for this email.
    pub async fn ensure_user(client: &Client, email: &str, name: &str) -> Result<String, tokio_postgres::Error> {
        if let Some(r) = client.query_opt("select id::text from auth.users where lower(email) = lower($1)", &[&email]).await? {
            return Ok(r.get(0));
        }
        let meta = Js::obj().with("full_name", Js::str(name)).with("name", Js::str(name)).stringify();
        let r = client.query_one("insert into auth.users (email, raw_user_meta_data) values ($1, $2::text::jsonb) returning id::text", &[&email, &meta]).await?;
        Ok(r.get(0))
    }

    /// The user as Supabase Auth's /user shows it.
    pub async fn user_record(client: &Client, id: &str) -> Result<Option<Js>, tokio_postgres::Error> {
        let r = client.query_opt("select id::text, email::text, raw_user_meta_data::text, email_confirmed_at::text from auth.users where id = $1::text::uuid", &[&id]).await?;
        let Some(r) = r else { return Ok(None) };
        let confirmed = r.get::<_, Option<String>>(3).map(Js::Str).unwrap_or(Js::Null);
        let meta = r.get::<_, Option<String>>(2).and_then(|t| json::parse(&t).ok()).unwrap_or(Js::Null);
        let email = r.get::<_, Option<String>>(1).map(Js::Str).unwrap_or(Js::Null);
        Ok(Some(
            Js::obj()
                .with("id", Js::Str(r.get(0)))
                .with("aud", Js::str("authenticated"))
                .with("role", Js::str("authenticated"))
                .with("email", email)
                .with("email_confirmed_at", confirmed.clone())
                .with("app_metadata", Js::obj().with("provider", Js::str("local")).with("providers", Js::Arr(vec![Js::str("local")])))
                .with("user_metadata", meta)
                .with("identities", Js::Arr(Vec::new()))
                .with("is_anonymous", Js::Bool(false))
                .with("created_at", confirmed.clone())
                .with("updated_at", confirmed),
        ))
    }

    pub async fn create_session(&self, client: &Client, user_id: &str) -> Result<Js, String> {
        let user = Self::user_record(client, user_id).await.map_err(|e| e.to_string())?.ok_or("No such user")?;
        let now = now_s();
        let payload = Js::obj()
            .with("email", user.get("email").cloned().unwrap_or(Js::Null))
            .with("role", Js::str("authenticated"))
            .with("aal", Js::str("aal1"))
            .with("session_id", Js::str(random_uuid()))
            .with("is_anonymous", Js::Bool(false))
            .with("user_metadata", user.get("user_metadata").cloned().unwrap_or(Js::Null))
            .with("app_metadata", user.get("app_metadata").cloned().unwrap_or(Js::Null))
            .with("sub", Js::str(user_id))
            .with("iss", Js::str(self.issuer.clone()))
            .with("aud", Js::str("authenticated"))
            .with("iat", Js::Num(now as f64))
            .with("exp", Js::Num((now + ACCESS_TTL_S) as f64));
        let access = self.sign(&payload)?;
        let refresh = b64url(&random_bytes(24));
        client.execute("insert into climbos_local.refresh_tokens (token, user_id) values ($1, $2::text::uuid)", &[&refresh, &user_id]).await.map_err(|e| e.to_string())?;
        Ok(Js::obj()
            .with("access_token", Js::Str(access))
            .with("token_type", Js::str("bearer"))
            .with("expires_in", Js::Num(ACCESS_TTL_S as f64))
            .with("expires_at", Js::Num((now + ACCESS_TTL_S) as f64))
            .with("refresh_token", Js::Str(refresh))
            .with("user", user))
    }

    /// A refresh token's new session (the old token is used up), or None.
    pub async fn refresh(&self, client: &Client, token: &str) -> Result<Option<Js>, String> {
        let r = client
            .query_opt("update climbos_local.refresh_tokens set revoked = true where token = $1 and not revoked returning user_id::text", &[&token])
            .await
            .map_err(|e| e.to_string())?;
        match r {
            Some(r) => self.create_session(client, &r.get::<_, String>(0)).await.map(Some),
            None => Ok(None),
        }
    }

    pub async fn sign_out(client: &Client, user_id: &str) -> Result<(), tokio_postgres::Error> {
        client.execute("update climbos_local.refresh_tokens set revoked = true where user_id = $1::text::uuid", &[&user_id]).await.map(|_| ())
    }
}

/// The table auth-core.ts creates when it opens.
pub const REFRESH_TOKENS_SQL: &str = "create table if not exists climbos_local.refresh_tokens (
  token text primary key, user_id uuid not null, created_at timestamptz not null default now(), revoked boolean not null default false
)";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signs_and_verifies_tokens_and_refuses_bad_ones() {
        let jwk = new_jwk().unwrap();
        let auth = Auth::from_jwk(&jwk, "climbos-local").unwrap();
        let keys = auth.jwks().stringify();
        assert!(!keys.contains("\"d\"") && keys.contains("\"kty\":\"EC\"") && keys.contains("\"use\":\"sig\""), "{keys}");
        let now = now_s() as f64;
        let claims = Js::obj().with("sub", Js::str("u1")).with("iss", Js::str("climbos-local")).with("aud", Js::str("authenticated")).with("exp", Js::Num(now + 60.0));
        let token = auth.sign(&claims).unwrap();
        assert_eq!(auth.verify(&token).unwrap().get("sub").and_then(Js::as_str), Some("u1"));
        // Tampered, expired, wrong issuer or audience, another key.
        let mut bad = token.clone();
        bad.insert(bad.len() - 3, 'A');
        assert!(auth.verify(&bad).is_none());
        let expired = auth.sign(&claims.clone().with("exp", Js::Num(now - 1.0))).unwrap();
        assert!(auth.verify(&expired).is_none());
        assert!(auth.verify(&auth.sign(&claims.clone().with("iss", Js::str("x"))).unwrap()).is_none());
        assert!(auth.verify(&auth.sign(&claims.clone().with("aud", Js::Arr(vec![Js::str("authenticated")]))).unwrap()).is_some());
        assert!(auth.verify(&auth.sign(&claims.clone().with("aud", Js::str("anon"))).unwrap()).is_none());
        let other = Auth::from_jwk(&new_jwk().unwrap(), "climbos-local").unwrap();
        assert!(other.verify(&token).is_none());
        assert!(auth.verify("a.b").is_none());
    }

    #[test]
    fn makes_v4_uuids() {
        let u = random_uuid();
        assert_eq!(u.len(), 36);
        assert_eq!(&u[14..15], "4");
        assert!(matches!(&u[19..20], "8" | "9" | "a" | "b"));
    }
}
