//! The certificate a host serves, for the infrastructure check (`infra_check`, packages/leads `checkTls`), in the
//! background window (docs/mac-architecture-plan.md stage 5). A web view can't open a TLS connection, and Node's
//! `tls.connect` (what the check used) isn't there: this does the same handshake in Rust.
//!
//! * Public addresses only: the name is resolved here and private, loopback and link-local answers are refused
//!   (the same rule as `net::is_private`), and the connection goes to the address that passed.
//! * The certificate is read even when it doesn't verify: the chain and the name are checked against Mozilla's root
//!   list (webpki-roots, the list Node ships) and the result is reported with Node's error codes
//!   (`CERT_HAS_EXPIRED`, `ERR_TLS_CERT_ALTNAME_INVALID`…) instead of failing the handshake.
//! * Nothing is sent after the handshake; ALPN offers http/1.1 as Node's check did.
//! * The leaf is parsed with x509-cert (RustCrypto): issuer O/CN, subject CN, validity, DNS and IP names, the
//!   fields `parsePeerCertificate` keeps.

use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::client::WebPkiServerVerifier;
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{CertificateError, DigitallySignedStruct, Error as TlsError, RootCertStore, SignatureScheme};
use serde_json::{json, Value};
use tauri::Webview;
use tokio::net::TcpStream;
use tokio_rustls::TlsConnector;
use x509_cert::der::Decode;
use x509_cert::ext::pkix::name::GeneralName;
use x509_cert::ext::pkix::SubjectAltName;
use x509_cert::Certificate;

fn err(code: &str, message: impl std::fmt::Display) -> String {
    json!({ "code": code, "message": message.to_string() }).to_string()
}

/// Verifies as webpki would, records the outcome, and lets the handshake go on either way.
#[derive(Debug)]
struct Recording {
    inner: Arc<WebPkiServerVerifier>,
    outcome: Mutex<Option<Result<(), TlsError>>>,
}

impl ServerCertVerifier for Recording {
    fn verify_server_cert(&self, end_entity: &CertificateDer<'_>, intermediates: &[CertificateDer<'_>], server_name: &ServerName<'_>, ocsp: &[u8], now: UnixTime) -> Result<ServerCertVerified, TlsError> {
        let r = self.inner.verify_server_cert(end_entity, intermediates, server_name, ocsp, now).map(|_| ());
        if let Ok(mut o) = self.outcome.lock() {
            *o = Some(r);
        }
        Ok(ServerCertVerified::assertion())
    }
    fn verify_tls12_signature(&self, message: &[u8], cert: &CertificateDer<'_>, dss: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, TlsError> {
        self.inner.verify_tls12_signature(message, cert, dss)
    }
    fn verify_tls13_signature(&self, message: &[u8], cert: &CertificateDer<'_>, dss: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, TlsError> {
        self.inner.verify_tls13_signature(message, cert, dss)
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.inner.supported_verify_schemes()
    }
}

/// Node's `authorizationError` code for a verification failure.
pub fn node_code(e: &TlsError, self_signed: bool) -> String {
    match e {
        TlsError::InvalidCertificate(c) => match c {
            CertificateError::Expired | CertificateError::ExpiredContext { .. } => "CERT_HAS_EXPIRED".into(),
            CertificateError::NotValidYet | CertificateError::NotValidYetContext { .. } => "CERT_NOT_YET_VALID".into(),
            CertificateError::NotValidForName | CertificateError::NotValidForNameContext { .. } => "ERR_TLS_CERT_ALTNAME_INVALID".into(),
            CertificateError::UnknownIssuer if self_signed => "DEPTH_ZERO_SELF_SIGNED_CERT".into(),
            CertificateError::UnknownIssuer => "UNABLE_TO_VERIFY_LEAF_SIGNATURE".into(),
            CertificateError::Revoked => "CERT_REVOKED".into(),
            CertificateError::BadSignature => "CERT_SIGNATURE_FAILURE".into(),
            other => format!("{other:?}"),
        },
        other => other.to_string(),
    }
}

fn names(name: &x509_cert::name::Name) -> (Option<String>, Option<String>) {
    // id-at-organizationName and id-at-commonName.
    const O: &str = "2.5.4.10";
    const CN: &str = "2.5.4.3";
    let mut o = None;
    let mut cn = None;
    for rdn in name.0.iter() {
        for atv in rdn.0.iter() {
            let oid = atv.oid.to_string();
            let text = atv.value.decode_as::<String>().ok().or_else(|| std::str::from_utf8(atv.value.value()).ok().map(str::to_string));
            if oid == O && o.is_none() {
                o = text;
            } else if oid == CN && cn.is_none() {
                cn = text;
            }
        }
    }
    (o, cn)
}

fn iso(t: &x509_cert::time::Time) -> String {
    let secs = t.to_unix_duration().as_secs() as i64;
    chrono_like(secs)
}

/// Seconds since 1970 as an ISO 8601 UTC string (no date crate needed for this one format).
fn chrono_like(secs: i64) -> String {
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    // Civil from days (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.000Z", rem / 3600, (rem % 3600) / 60, rem % 60)
}

/// What Node's `getPeerCertificate()` gives that the check keeps, from the leaf's DER.
pub fn describe(der: &[u8]) -> Option<Value> {
    let cert = Certificate::from_der(der).ok()?;
    let tbs = &cert.tbs_certificate;
    let (issuer_o, issuer_cn) = names(&tbs.issuer);
    let (_, subject_cn) = names(&tbs.subject);
    let mut sans: Vec<String> = Vec::new();
    for ext in tbs.extensions.iter().flatten() {
        if ext.extn_id.to_string() != "2.5.29.17" {
            continue;
        }
        if let Ok(alt) = SubjectAltName::from_der(ext.extn_value.as_bytes()) {
            for n in alt.0 {
                match n {
                    GeneralName::DnsName(d) => sans.push(format!("DNS:{}", d.as_str())),
                    GeneralName::IpAddress(ip) => {
                        let b = ip.as_bytes();
                        if b.len() == 4 {
                            sans.push(format!("IP Address:{}.{}.{}.{}", b[0], b[1], b[2], b[3]));
                        } else if b.len() == 16 {
                            let a: [u8; 16] = b.try_into().ok()?;
                            sans.push(format!("IP Address:{}", std::net::Ipv6Addr::from(a)));
                        }
                    }
                    _ => {}
                }
            }
        }
    }
    let self_signed = tbs.issuer == tbs.subject;
    Some(json!({
        "issuer": { "O": issuer_o, "CN": issuer_cn },
        "subject": { "CN": subject_cn },
        "valid_from": iso(&tbs.validity.not_before),
        "valid_to": iso(&tbs.validity.not_after),
        "subjectaltname": sans.join(", "),
        "selfSigned": self_signed,
    }))
}

/// The TLS handshake with `host` on `port` (public addresses only): the leaf's fields, whether it verified, and
/// Node's code for why not.
pub async fn peer(host: &str, port: u16, timeout: Duration) -> Result<Value, String> {
    let name = ServerName::try_from(host.to_string()).map_err(|e| err("EINVAL", e))?;
    let addrs: Vec<SocketAddr> = tokio::time::timeout(timeout, tokio::net::lookup_host((host, port)))
        .await
        .map_err(|_| err("ETIMEOUT", "DNS timed out"))?
        .map_err(|e| err("ENOTFOUND", format!("getaddrinfo ENOTFOUND {host}: {e}")))?
        .collect();
    let addr = addrs.iter().copied().find(|a| !crate::net::is_private(a.ip())).ok_or_else(|| {
        if addrs.is_empty() {
            err("ENOTFOUND", format!("getaddrinfo ENOTFOUND {host}"))
        } else {
            err("EBLOCKED", format!("{host} resolves to a private address"))
        }
    })?;
    let roots = Arc::new(RootCertStore { roots: webpki_roots::TLS_SERVER_ROOTS.to_vec() });
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let inner = WebPkiServerVerifier::builder_with_provider(roots, provider.clone()).build().map_err(|e| err("EINVAL", e))?;
    let recording = Arc::new(Recording { inner, outcome: Mutex::new(None) });
    let mut config = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|e| err("EINVAL", e))?
        .dangerous()
        .with_custom_certificate_verifier(recording.clone())
        .with_no_client_auth();
    config.alpn_protocols = vec![b"http/1.1".to_vec()];
    let connector = TlsConnector::from(Arc::new(config));
    let work = async {
        let tcp = TcpStream::connect(addr).await.map_err(|e| err("ECONNREFUSED", e))?;
        connector.connect(name, tcp).await.map_err(|e| err("ECONNRESET", e))
    };
    let tls = tokio::time::timeout(timeout, work).await.map_err(|_| err("ETIMEOUT", "TLS timed out"))??;
    let (_, conn) = tls.get_ref();
    let protocol = match conn.protocol_version() {
        Some(rustls::ProtocolVersion::TLSv1_3) => Some("TLSv1.3"),
        Some(rustls::ProtocolVersion::TLSv1_2) => Some("TLSv1.2"),
        _ => None,
    };
    let leaf = conn.peer_certificates().and_then(|c| c.first()).map(|c| c.as_ref().to_vec());
    let cert = leaf.as_deref().and_then(describe);
    let self_signed = cert.as_ref().and_then(|c| c["selfSigned"].as_bool()).unwrap_or(false);
    let outcome = recording.outcome.lock().ok().and_then(|o| o.clone());
    let (authorized, error) = match outcome {
        Some(Ok(())) => (true, None),
        Some(Err(e)) => (false, Some(node_code(&e, self_signed))),
        None => (false, Some("no certificate".to_string())),
    };
    Ok(json!({ "cert": cert, "authorized": authorized, "error": error, "protocol": protocol }))
}

/// `net_tls_peer {host, port, timeoutMs}` for the background window (packages/platform `tls`).
#[tauri::command]
pub async fn net_tls_peer(webview: Webview, host: String, port: Option<u16>, timeout_ms: Option<u64>) -> Result<Value, String> {
    crate::background::guard(&webview)?;
    if host.is_empty() || host.len() > 253 {
        return Err(err("EINVAL", "Bad name"));
    }
    peer(&host, port.unwrap_or(443), Duration::from_millis(timeout_ms.unwrap_or(8_000).min(30_000))).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn iso_dates() {
        assert_eq!(chrono_like(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(chrono_like(1_798_761_600), "2027-01-01T00:00:00.000Z");
        assert_eq!(chrono_like(1_709_251_199), "2024-02-29T23:59:59.000Z");
    }

    #[test]
    fn node_codes() {
        assert_eq!(node_code(&TlsError::InvalidCertificate(CertificateError::Expired), false), "CERT_HAS_EXPIRED");
        assert_eq!(node_code(&TlsError::InvalidCertificate(CertificateError::NotValidForName), false), "ERR_TLS_CERT_ALTNAME_INVALID");
        assert_eq!(node_code(&TlsError::InvalidCertificate(CertificateError::UnknownIssuer), true), "DEPTH_ZERO_SELF_SIGNED_CERT");
        assert_eq!(node_code(&TlsError::InvalidCertificate(CertificateError::UnknownIssuer), false), "UNABLE_TO_VERIFY_LEAF_SIGNATURE");
    }

    #[test]
    fn refuses_private_names() {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let out = rt.block_on(peer("localhost", 443, Duration::from_secs(5)));
        assert!(out.unwrap_err().contains("EBLOCKED"));
    }

    /// Network: a real handshake (run by hand: `cargo test --lib net_tls -- --ignored`).
    #[test]
    #[ignore]
    fn reads_a_real_certificate() {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let out = rt.block_on(peer("example.com", 443, Duration::from_secs(10))).unwrap();
        assert_eq!(out["authorized"], true);
        assert!(out["cert"]["subjectaltname"].as_str().unwrap().contains("DNS:"));
        let bad = rt.block_on(peer("expired.badssl.com", 443, Duration::from_secs(10))).unwrap();
        assert_eq!(bad["error"], "CERT_HAS_EXPIRED");
    }
}
