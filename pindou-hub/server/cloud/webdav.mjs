// 拼豆仓 Hub 个人云端加密同步插件（WebDAV + AES-256-GCM 端到端加密）
// 零外部依赖，仅使用 Node 22+ 原生 node:crypto 与 fetch。
// 环境变量：
//   PINDOU_WEBDAV_URL    WebDAV 目录地址（如 https://dav.jianguoyun.com/dav/pindou-hub）
//   PINDOU_WEBDAV_USER   WebDAV 用户名
//   PINDOU_WEBDAV_PASS   WebDAV 密码 / 应用专用密码
//   PINDOU_CLOUD_SECRET  端到端加密口令（可选，默认回退到 PINDOU_WEBDAV_PASS）
import crypto from "node:crypto";

export const ENVELOPE_VERSION = 1;
export const ENVELOPE_ALG = "aes-256-gcm";
export const DEFAULT_BACKUP_FILENAME = "pindou-hub-backup.enc.json";

const SALT_BYTES = 16;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;

function requireSecret(secret) {
  if (typeof secret !== "string" || secret.length === 0) {
    throw Object.assign(new Error("缺少加密口令（PINDOU_CLOUD_SECRET / PINDOU_WEBDAV_PASS）"), { status: 400 });
  }
  return secret;
}

/**
 * 使用口令派生的 AES-256-GCM 加密任意可 JSON 序列化的对象。
 * 输出 JSON 封包：{ v: 1, alg: "aes-256-gcm", salt, iv, tag, data }
 */
export function encryptPayload(payloadObj, secret) {
  const passphrase = requireSecret(secret);
  const salt = crypto.randomBytes(SALT_BYTES);
  const iv = crypto.randomBytes(IV_BYTES);
  const key = crypto.scryptSync(passphrase, salt, KEY_BYTES);

  const plaintext = Buffer.from(JSON.stringify(payloadObj), "utf8");
  const cipher = crypto.createCipheriv(ENVELOPE_ALG, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();

  return {
    v: ENVELOPE_VERSION,
    alg: ENVELOPE_ALG,
    salt: salt.toString("base64"),
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    data: encrypted.toString("base64")
  };
}

/**
 * 解密 AES-256-GCM JSON 封包并还原原始对象。
 * 口令错误或密文/IV/Tag 被篡改时抛出错误。
 */
export function decryptPayload(envelopeInput, secret) {
  const passphrase = requireSecret(secret);
  const envelope = typeof envelopeInput === "string" ? JSON.parse(envelopeInput) : envelopeInput;

  if (!envelope || typeof envelope !== "object") {
    throw Object.assign(new Error("加密封包格式无效"), { status: 400 });
  }
  if (envelope.v !== ENVELOPE_VERSION || envelope.alg !== ENVELOPE_ALG) {
    throw Object.assign(new Error(`不支持的加密封包版本或算法: v=${envelope.v}, alg=${envelope.alg}`), { status: 400 });
  }
  if (
    typeof envelope.salt !== "string" ||
    typeof envelope.iv !== "string" ||
    typeof envelope.tag !== "string" ||
    typeof envelope.data !== "string"
  ) {
    throw Object.assign(new Error("加密封包缺少必要字段"), { status: 400 });
  }

  const salt = Buffer.from(envelope.salt, "base64");
  const iv = Buffer.from(envelope.iv, "base64");
  const tag = Buffer.from(envelope.tag, "base64");
  const data = Buffer.from(envelope.data, "base64");

  if (salt.length !== SALT_BYTES || iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw Object.assign(new Error("加密封包参数长度非法"), { status: 400 });
  }

  const key = crypto.scryptSync(passphrase, salt, KEY_BYTES);
  const decipher = crypto.createDecipheriv(ENVELOPE_ALG, key, iv);
  decipher.setAuthTag(tag);

  let decrypted;
  try {
    decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
  } catch {
    throw Object.assign(new Error("解密失败：口令错误或密文已被篡改"), { status: 400 });
  }

  try {
    return JSON.parse(decrypted.toString("utf8"));
  } catch {
    throw Object.assign(new Error("解密后的 JSON 数据损坏"), { status: 400 });
  }
}

export function loadWebDavConfig(env = process.env) {
  const url = String(env.PINDOU_WEBDAV_URL ?? "").trim().replace(/\/+$/, "");
  const user = String(env.PINDOU_WEBDAV_USER ?? "").trim();
  const pass = String(env.PINDOU_WEBDAV_PASS ?? "");
  const customSecret = String(env.PINDOU_CLOUD_SECRET ?? "");
  const secret = customSecret || pass;
  const configured = Boolean(url && user && pass && secret);
  return {
    url,
    user,
    pass,
    secret,
    hasCustomSecret: Boolean(customSecret),
    configured,
    filename: DEFAULT_BACKUP_FILENAME
  };
}

function maskUrl(rawUrl) {
  if (!rawUrl) return "";
  try {
    const u = new URL(rawUrl);
    u.username = "";
    u.password = "";
    u.search = "";
    u.hash = "";
    return u.toString().replace(/\/+$/, "");
  } catch {
    return "(无效 URL)";
  }
}

function maskUser(user) {
  if (!user) return "";
  const at = user.indexOf("@");
  if (at > 1) {
    return `${user[0]}***${user.slice(at)}`;
  }
  if (user.length <= 2) return `${user[0]}*`;
  return `${user[0]}***${user[user.length - 1]}`;
}

export function cloudStatus(env = process.env) {
  const cfg = loadWebDavConfig(env);
  return {
    configured: cfg.configured,
    provider: "webdav",
    url: maskUrl(cfg.url),
    user: maskUser(cfg.user),
    filename: cfg.filename,
    hasCustomSecret: cfg.hasCustomSecret,
    encryption: ENVELOPE_ALG,
    reason: cfg.configured ? "" : "未配置 WebDAV（需设置 PINDOU_WEBDAV_URL、PINDOU_WEBDAV_USER、PINDOU_WEBDAV_PASS）"
  };
}

function normalizeConfig(config) {
  const url = String(config?.url ?? "").trim().replace(/\/+$/, "");
  const user = String(config?.user ?? "").trim();
  const pass = String(config?.pass ?? "");
  const secret = String(config?.secret || pass);
  const filename = String(config?.filename || DEFAULT_BACKUP_FILENAME).replace(/^\/+/, "");
  if (!url || !user || !pass) {
    throw Object.assign(new Error("WebDAV 配置不完整（需要 url、user、pass）"), { status: 400 });
  }
  return { url, user, pass, secret, filename };
}

function basicAuthHeader(user, pass) {
  return `Basic ${Buffer.from(`${user}:${pass}`, "utf8").toString("base64")}`;
}

/**
 * 加密并推送备份到 WebDAV：自动 MKCOL 建目录 + PUT 上传 pindou-hub-backup.enc.json。
 */
export async function pushEncryptedBackup(config, payloadObj, { fetchImpl = globalThis.fetch } = {}) {
  const { url, user, pass, secret, filename } = normalizeConfig(config);
  const envelope = encryptPayload(payloadObj, secret);
  const body = JSON.stringify(envelope);
  const auth = basicAuthHeader(user, pass);

  // 尝试确保目标目录存在（201 已创建，405/301/200/204 通常表示目录已存在）
  const mkcolRes = await fetchImpl(`${url}/`, {
    method: "MKCOL",
    headers: { authorization: auth },
    signal: AbortSignal.timeout(30_000)
  });
  if (![200, 201, 204, 301, 302, 405].includes(mkcolRes.status)) {
    throw Object.assign(new Error(`WebDAV MKCOL 失败（HTTP ${mkcolRes.status}）`), { status: 502 });
  }

  const targetUrl = `${url}/${encodeURIComponent(filename)}`;
  const putRes = await fetchImpl(targetUrl, {
    method: "PUT",
    headers: {
      authorization: auth,
      "content-type": "application/json; charset=utf-8"
    },
    body,
    signal: AbortSignal.timeout(60_000)
  });

  if (!putRes.ok) {
    throw Object.assign(new Error(`WebDAV 上传失败（HTTP ${putRes.status}）`), { status: 502 });
  }

  return {
    ok: true,
    filename,
    bytes: Buffer.byteLength(body, "utf8"),
    uploadedAt: Date.now()
  };
}

/**
 * 从 WebDAV 拉取加密备份并解密返回原始对象。
 */
export async function pullEncryptedBackup(config, { fetchImpl = globalThis.fetch } = {}) {
  const { url, user, pass, secret, filename } = normalizeConfig(config);
  const auth = basicAuthHeader(user, pass);
  const targetUrl = `${url}/${encodeURIComponent(filename)}`;

  const res = await fetchImpl(targetUrl, {
    method: "GET",
    headers: { authorization: auth },
    signal: AbortSignal.timeout(60_000)
  });

  if (res.status === 404) {
    throw Object.assign(new Error("WebDAV 上尚未找到备份文件"), { status: 404 });
  }
  if (!res.ok) {
    throw Object.assign(new Error(`WebDAV 下载失败（HTTP ${res.status}）`), { status: 502 });
  }

  const text = await res.text();
  let envelope;
  try {
    envelope = JSON.parse(text);
  } catch {
    throw Object.assign(new Error("WebDAV 备份文件不是有效的 JSON 封包"), { status: 502 });
  }

  return decryptPayload(envelope, secret);
}
