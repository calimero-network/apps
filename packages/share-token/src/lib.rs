//! A share token is `hex(body).hex(tag)`: the body is a JSON `SharePayload`, the
//! tag the app's signature over those exact bytes. The app supplies the signer
//! and verifier, owns the epoch state, and decides what the subject grants.

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

pub const MAX_TOKEN_LEN: usize = 2_048; // a real token is under 1 KiB
pub const SHARE_PURPOSE: &str = "share"; // what a token is signed for

/// What a token's tag covers. `subject` is flattened, so its fields sit beside
/// the common ones in the JSON body.
#[derive(Serialize, Deserialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SharePayload<T> {
    pub purpose: String,
    pub by: String,  // the minter
    pub expiry: u64, // seconds
    pub epoch: u64,
    pub app_id: String, // the conversation it was minted in
    #[serde(flatten)]
    pub subject: T,
}

#[derive(Debug, PartialEq, Eq)]
pub enum ShareError {
    /// Too long, not `body.tag` in hex, not a payload, or the wrong purpose.
    Malformed,
    BadSignature,
    WrongApp,
    Expired,
    /// The signer or verifier itself failed.
    Host(String),
}

/// The token for `payload`, signed by `sign` over its JSON bytes.
pub fn mint<T: Serialize>(
    payload: &SharePayload<T>,
    sign: impl FnOnce(&[u8]) -> Result<Vec<u8>, String>,
) -> Result<String, ShareError> {
    let body = serde_json::to_vec(payload).map_err(|e| ShareError::Host(e.to_string()))?;
    let tag = sign(&body).map_err(ShareError::Host)?;
    let token = format!("{}.{}", hex::encode(&body), hex::encode(tag));
    if token.len() > MAX_TOKEN_LEN {
        return Err(ShareError::Malformed); // `open` would refuse it
    }
    Ok(token)
}

/// The payload of a token `verify` accepts, made for `SHARE_PURPOSE` and
/// `app_id` and not expired at `now` (seconds). The caller checks `epoch`.
pub fn open<T: DeserializeOwned>(
    token: &str,
    app_id: &str,
    now: u64,
    verify: impl FnOnce(&[u8], &[u8]) -> Result<bool, String>,
) -> Result<SharePayload<T>, ShareError> {
    if token.len() > MAX_TOKEN_LEN {
        return Err(ShareError::Malformed);
    }
    let (body, tag) = token.split_once('.').ok_or(ShareError::Malformed)?;
    let body = hex::decode(body).map_err(|_| ShareError::Malformed)?;
    let tag = hex::decode(tag).map_err(|_| ShareError::Malformed)?;
    if !verify(&body, &tag).map_err(ShareError::Host)? {
        return Err(ShareError::BadSignature);
    }
    let payload: SharePayload<T> =
        serde_json::from_slice(&body).map_err(|_| ShareError::Malformed)?;
    if payload.purpose != SHARE_PURPOSE {
        return Err(ShareError::Malformed);
    }
    if payload.app_id != app_id {
        return Err(ShareError::WrongApp);
    }
    if payload.expiry <= now {
        return Err(ShareError::Expired);
    }
    Ok(payload)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Serialize, Deserialize, Debug, PartialEq, Eq)]
    #[serde(rename_all = "camelCase")]
    struct Blob {
        blob_id: String,
    }

    const APP: &str = "app-1";
    const NOW: u64 = 1_000;

    // A toy tag: the body reversed.
    fn sign(body: &[u8]) -> Result<Vec<u8>, String> {
        Ok(body.iter().rev().copied().collect())
    }
    fn verify(body: &[u8], tag: &[u8]) -> Result<bool, String> {
        Ok(sign(body).unwrap() == tag)
    }

    fn payload(purpose: &str, app: &str, expiry: u64) -> SharePayload<Blob> {
        SharePayload {
            purpose: purpose.into(),
            by: "bob".into(),
            expiry,
            epoch: 3,
            app_id: app.into(),
            subject: Blob {
                blob_id: "ab".into(),
            },
        }
    }

    fn token(p: &SharePayload<Blob>) -> String {
        mint(p, sign).unwrap()
    }

    fn open_blob(t: &str) -> Result<SharePayload<Blob>, ShareError> {
        open(t, APP, NOW, verify)
    }

    #[test]
    fn a_minted_token_opens() {
        let p = payload(SHARE_PURPOSE, APP, NOW + 1);
        assert_eq!(open_blob(&token(&p)), Ok(p));
    }

    // A token the chat app minted before this crate existed: JSON bytes and a
    // tag it signed, in chat's field order.
    #[test]
    fn a_token_minted_before_the_crate_still_opens() {
        let body = br#"{"purpose":"share","blobId":"ab","by":"bob","expiry":1001,"epoch":3,"appId":"app-1"}"#;
        let old = format!("{}.{}", hex::encode(body), hex::encode(sign(body).unwrap()));
        assert_eq!(open_blob(&old), Ok(payload(SHARE_PURPOSE, APP, NOW + 1)));
    }

    #[test]
    fn a_forged_tag_is_refused() {
        let t = token(&payload(SHARE_PURPOSE, APP, NOW + 1));
        let (body, _) = t.split_once('.').unwrap();
        assert_eq!(
            open_blob(&format!("{body}.00")),
            Err(ShareError::BadSignature)
        );
    }

    #[test]
    fn a_tampered_body_is_refused() {
        let t = token(&payload(SHARE_PURPOSE, APP, NOW + 1));
        let (_, tag) = t.split_once('.').unwrap();
        let body = serde_json::to_vec(&payload(SHARE_PURPOSE, APP, NOW + 9_999)).unwrap();
        assert_eq!(
            open_blob(&format!("{}.{tag}", hex::encode(body))),
            Err(ShareError::BadSignature)
        );
    }

    #[test]
    fn malformed_tokens_are_refused() {
        for t in ["", "nodot", "zz.00", "00.zz", "00.00"] {
            assert!(open_blob(t).is_err(), "{t}");
        }
        // Validly signed, but not a payload.
        let body = b"{}";
        let t = format!("{}.{}", hex::encode(body), hex::encode(sign(body).unwrap()));
        assert_eq!(open_blob(&t), Err(ShareError::Malformed));
    }

    #[test]
    fn a_token_over_the_length_cap_is_refused() {
        let t = token(&payload(SHARE_PURPOSE, APP, NOW + 1));
        let padded = format!("{t}{}", "0".repeat(MAX_TOKEN_LEN));
        assert_eq!(open_blob(&padded), Err(ShareError::Malformed));
    }

    #[test]
    fn a_token_over_the_length_cap_is_not_minted() {
        let mut p = payload(SHARE_PURPOSE, APP, NOW + 1);
        p.subject.blob_id = "a".repeat(MAX_TOKEN_LEN);
        assert_eq!(mint(&p, sign), Err(ShareError::Malformed));
    }

    #[test]
    fn a_subject_field_named_like_a_common_one_fails_closed() {
        #[derive(Serialize, Deserialize, Debug, PartialEq, Eq)]
        struct Clash {
            purpose: String,
        }
        let p = SharePayload {
            purpose: SHARE_PURPOSE.into(),
            by: "alice".into(),
            expiry: NOW + 1,
            epoch: 0,
            app_id: APP.into(),
            subject: Clash {
                purpose: "other".into(),
            },
        };
        let t = mint(&p, sign).unwrap();
        assert_eq!(
            open::<Clash>(&t, APP, NOW, verify),
            Err(ShareError::Malformed)
        );
    }

    #[test]
    fn a_token_for_another_purpose_is_refused() {
        let t = token(&payload("invite", APP, NOW + 1));
        assert_eq!(open_blob(&t), Err(ShareError::Malformed));
    }

    #[test]
    fn a_token_from_another_app_is_refused() {
        let t = token(&payload(SHARE_PURPOSE, "app-2", NOW + 1));
        assert_eq!(open_blob(&t), Err(ShareError::WrongApp));
    }

    #[test]
    fn an_expired_token_is_refused_from_its_expiry_second() {
        let t = token(&payload(SHARE_PURPOSE, APP, NOW));
        assert_eq!(open_blob(&t), Err(ShareError::Expired));
    }

    #[test]
    fn a_failing_signer_or_verifier_is_reported() {
        let p = payload(SHARE_PURPOSE, APP, NOW + 1);
        assert_eq!(
            mint(&p, |_| Err("no key".into())),
            Err(ShareError::Host("no key".into()))
        );
        let t = token(&p);
        assert_eq!(
            open::<Blob>(&t, APP, NOW, |_, _| Err("no key".into())),
            Err(ShareError::Host("no key".into()))
        );
    }
}
