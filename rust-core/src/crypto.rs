use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use hmac::Hmac;
use pbkdf2::pbkdf2;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use zeroize::Zeroize;

const SCHEMA: &str = "jingzhan-encrypted-v1";
const ALG: &str = "PBKDF2-SHA256-AES256-GCM";
const DEFAULT_ITER: u32 = 600_000; // R36 OWASP PBKDF2-HMAC-SHA256
const LEGACY_ITER: u32 = 120_000;

#[derive(Serialize, Deserialize)]
struct BackupEnvelope {
    schema: String,
    #[serde(default)]
    alg: String,
    #[serde(default = "default_iter")]
    iter: u32,
    #[serde(default)]
    aad: bool,
    salt: String,
    iv: String,
    ct: String,
}

fn default_iter() -> u32 {
    LEGACY_ITER // envelopes without iter predate the field (120k)
}

pub fn encrypt_backup_with_password(plaintext: &str, password: &str) -> Result<String, String> {
    if password.is_empty() {
        return Err("加密口令不能为空".to_string());
    }
    let mut salt = [0u8; 16];
    let mut iv = [0u8; 12];
    rand::rngs::OsRng.fill_bytes(&mut salt);
    rand::rngs::OsRng.fill_bytes(&mut iv);

    let mut key = [0u8; 32];
    pbkdf2::<Hmac<Sha256>>(password.as_bytes(), &salt, DEFAULT_ITER, &mut key)
        .map_err(|e| format!("密钥派生失败: {}", e))?;

    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| format!("初始化加密器失败: {}", e))?;
    let aad_str = format!("{}|{}|{}", SCHEMA, ALG, DEFAULT_ITER);
    let ct = cipher
        .encrypt(
            Nonce::from_slice(&iv),
            Payload {
                msg: plaintext.as_bytes(),
                aad: aad_str.as_bytes(),
            },
        )
        .map_err(|e| format!("AES-GCM 加密失败: {}", e));
    key.zeroize();
    let ct_bytes = ct?;

    let env = BackupEnvelope {
        schema: SCHEMA.to_string(),
        alg: ALG.to_string(),
        iter: DEFAULT_ITER,
        aad: true,
        salt: B64.encode(salt),
        iv: B64.encode(iv),
        ct: B64.encode(ct_bytes),
    };
    serde_json::to_string_pretty(&env).map_err(|e| format!("序列化加密包失败: {}", e))
}

pub fn decrypt_backup_with_password(envelope_json: &str, password: &str) -> Result<String, String> {
    if password.is_empty() { return Err("解密口令不能为空".to_string()); }
    let env: BackupEnvelope =
        serde_json::from_str(envelope_json).map_err(|_| "不是有效的加密备份格式".to_string())?;
    if env.schema != SCHEMA {
        return Err("不是有效的加密备份格式".to_string());
    }
    if !env.alg.is_empty() && env.alg != ALG {
        return Err(format!("不支持的加密算法: {}", env.alg));
    }
    if !(100_000..=2_000_000).contains(&env.iter) {
        return Err(format!("加密迭代次数超出安全范围: {}", env.iter));
    }
    let salt = B64
        .decode(env.salt.trim())
        .map_err(|_| "加密盐值损坏".to_string())?;
    let iv = B64
        .decode(env.iv.trim())
        .map_err(|_| "加密向量损坏".to_string())?;
    let ct = B64
        .decode(env.ct.trim())
        .map_err(|_| "加密密文损坏".to_string())?;
    if salt.len() < 8 { return Err("加密盐值长度非法".to_string()); }
    if iv.len() != 12 {
        return Err("加密 IV 长度非法".to_string());
    }

    let mut key = [0u8; 32];
    pbkdf2::<Hmac<Sha256>>(password.as_bytes(), &salt, env.iter, &mut key)
        .map_err(|e| format!("密钥派生失败: {}", e))?;

    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| format!("初始化解密器失败: {}", e))?;
    let eff_alg = if env.alg.is_empty() { ALG } else { &env.alg };
    let aad_str = format!("{}|{}|{}", SCHEMA, eff_alg, env.iter);
    let plain = if env.aad {
        cipher.decrypt(
            Nonce::from_slice(&iv),
            Payload {
                msg: ct.as_slice(),
                aad: aad_str.as_bytes(),
            },
        )
    } else {
        cipher.decrypt(Nonce::from_slice(&iv), ct.as_slice())
    };
    key.zeroize();

    let mut plain_bytes = plain.map_err(|_| "解密失败：口令错误或备份已损坏".to_string())?;
    let res = String::from_utf8(plain_bytes.clone()).map_err(|_| "解密结果非有效 UTF-8 文本".to_string());
    plain_bytes.zeroize();
    res
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_r36_new_iter_600k_and_legacy_120k_decrypts() {
        let enc = encrypt_backup_with_password("x", "pw-123456").unwrap();
        let v: serde_json::Value = serde_json::from_str(&enc).unwrap();
        assert_eq!(v["iter"], 600_000);
        // Build a legacy 120k envelope exactly as old code did (AAD carries iter).
        let salt = [7u8; 16]; let iv = [3u8; 12];
        let mut key = [0u8; 32];
        pbkdf2::<Hmac<Sha256>>(b"pw-123456", &salt, LEGACY_ITER, &mut key).unwrap();
        let cipher = Aes256Gcm::new_from_slice(&key).unwrap();
        let aad = format!("{}|{}|{}", SCHEMA, ALG, LEGACY_ITER);
        let ct = cipher.encrypt(Nonce::from_slice(&iv), Payload { msg: b"legacy-msg", aad: aad.as_bytes() }).unwrap();
        let legacy = serde_json::json!({"schema":SCHEMA,"alg":ALG,"iter":LEGACY_ITER,"aad":true,
            "salt":B64.encode(salt),"iv":B64.encode(iv),"ct":B64.encode(ct)}).to_string();
        assert_eq!(decrypt_backup_with_password(&legacy, "pw-123456").unwrap(), "legacy-msg");
    }
    #[test]
    fn test_encrypt_decrypt_backup_roundtrip_and_wrong_password() {
        let msg = r#"{"stations":[{"id":"s1","name":"镜站"}]}"#;
        let enc = encrypt_backup_with_password(msg, "s3cr3t-pass").unwrap();
        assert!(enc.contains("jingzhan-encrypted-v1"));
        let dec = decrypt_backup_with_password(&enc, "s3cr3t-pass").unwrap();
        assert_eq!(dec, msg);
        assert!(decrypt_backup_with_password(&enc, "wrong-pass").is_err());
    }
}
