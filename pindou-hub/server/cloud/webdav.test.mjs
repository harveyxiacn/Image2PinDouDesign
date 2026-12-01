import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import {
  cloudStatus,
  decryptPayload,
  encryptPayload,
  loadWebDavConfig,
  pullEncryptedBackup,
  pushEncryptedBackup
} from "./webdav.mjs";
import { runLocalBackup } from "../backup.mjs";

test("AES-256-GCM encrypt/decrypt round-trip with valid envelope structure", () => {
  const payload = {
    app: "pindou-hub",
    exportedAt: 1700000000000,
    records: [
      { collection: "patterns", id: "p1", updatedAt: 100, data: { name: "皮卡丘图纸", counts: { A1: 42, H7: 18 } } },
      { collection: "txns", id: "t1", updatedAt: 200, data: { code: "A1", delta: 1000, note: "拼豆补货" } }
    ]
  };
  const secret = "my-strong-cloud-passphrase!";
  const env1 = encryptPayload(payload, secret);
  const env2 = encryptPayload(payload, secret);

  assert.equal(env1.v, 1);
  assert.equal(env1.alg, "aes-256-gcm");
  assert.equal(Buffer.from(env1.salt, "base64").length, 16);
  assert.equal(Buffer.from(env1.iv, "base64").length, 12);
  assert.equal(Buffer.from(env1.tag, "base64").length, 16);
  assert.ok(Buffer.from(env1.data, "base64").length > 0);

  // 每次加密使用随机 salt 与 iv，密文不重复，且不包含明文
  assert.notEqual(env1.salt, env2.salt);
  assert.notEqual(env1.iv, env2.iv);
  assert.notEqual(env1.data, env2.data);
  assert.equal(JSON.stringify(env1).includes("皮卡丘图纸"), false);

  assert.deepEqual(decryptPayload(env1, secret), payload);
  assert.deepEqual(decryptPayload(JSON.stringify(env2), secret), payload);
});

test("AES-256-GCM rejects wrong passphrase", () => {
  const envelope = encryptPayload({ secretData: "hello pindou" }, "correct-pass");
  assert.throws(() => decryptPayload(envelope, "wrong-pass"), /解密失败/);
});

test("AES-256-GCM detects ciphertext, authTag, and IV tampering", () => {
  const envelope = encryptPayload({ items: [1, 2, 3], name: "测试" }, "tamper-pass");

  // 1. 篡改密文 data 的 1 个比特
  const badData = Buffer.from(envelope.data, "base64");
  badData[0] ^= 0x01;
  assert.throws(
    () => decryptPayload({ ...envelope, data: badData.toString("base64") }, "tamper-pass"),
    /解密失败/
  );

  // 2. 篡改 authTag 的 1 个比特
  const badTag = Buffer.from(envelope.tag, "base64");
  badTag[badTag.length - 1] ^= 0x80;
  assert.throws(
    () => decryptPayload({ ...envelope, tag: badTag.toString("base64") }, "tamper-pass"),
    /解密失败/
  );

  // 3. 篡改 iv 的 1 个比特
  const badIv = Buffer.from(envelope.iv, "base64");
  badIv[0] ^= 0x04;
  assert.throws(
    () => decryptPayload({ ...envelope, iv: badIv.toString("base64") }, "tamper-pass"),
    /解密失败/
  );
});

test("loadWebDavConfig fallback secret and cloudStatus redaction", () => {
  const cfg = loadWebDavConfig({
    PINDOU_WEBDAV_URL: "https://alice:topsecret@dav.example.com/dav/pindou/",
    PINDOU_WEBDAV_USER: "alice@example.com",
    PINDOU_WEBDAV_PASS: "app-pass-123"
  });
  assert.equal(cfg.configured, true);
  assert.equal(cfg.secret, "app-pass-123", "falls back to PINDOU_WEBDAV_PASS");
  assert.equal(cfg.hasCustomSecret, false);

  const status = cloudStatus({
    PINDOU_WEBDAV_URL: "https://alice:topsecret@dav.example.com/dav/pindou/?token=leak",
    PINDOU_WEBDAV_USER: "alice@example.com",
    PINDOU_WEBDAV_PASS: "app-pass-123"
  });
  assert.equal(status.configured, true);
  assert.equal(status.url, "https://dav.example.com/dav/pindou");
  assert.equal(status.user, "a***@example.com");
  assert.equal(JSON.stringify(status).includes("topsecret"), false);
  assert.equal(JSON.stringify(status).includes("app-pass-123"), false);
});

test("WebDAV pushEncryptedBackup & pullEncryptedBackup with mock WebDAV transport", async () => {
  const expectedAuth = `Basic ${Buffer.from("tester:davpass").toString("base64")}`;
  const files = new Map();
  let mkcolCalled = false;

  const mockFetch = async (url, init = {}) => {
    const auth = init.headers?.authorization ?? init.headers?.Authorization;
    if (auth !== expectedAuth) {
      return new Response("unauthorized", { status: 401 });
    }
    const method = (init.method ?? "GET").toUpperCase();
    if (method === "MKCOL") {
      mkcolCalled = true;
      return new Response(null, { status: 201 });
    }
    if (method === "PUT") {
      files.set(String(url), String(init.body ?? ""));
      return new Response(null, { status: 201 });
    }
    if (method === "GET") {
      if (!files.has(String(url))) return new Response(null, { status: 404 });
      return new Response(files.get(String(url)), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    }
    return new Response(null, { status: 405 });
  };

  const config = {
    url: "https://dav.example.com/dav/pindou",
    user: "tester",
    pass: "davpass",
    secret: "e2e-cloud-secret"
  };
  const payload = {
    app: "pindou-hub",
    exportedAt: 1700001234567,
    records: [{ collection: "patterns", id: "p9", updatedAt: 999, data: { name: "云端图纸" } }]
  };

  const pushed = await pushEncryptedBackup(config, payload, { fetchImpl: mockFetch });
  assert.equal(mkcolCalled, true);
  assert.equal(pushed.ok, true);
  assert.equal(pushed.filename, "pindou-hub-backup.enc.json");

  const storedRaw = files.get("https://dav.example.com/dav/pindou/pindou-hub-backup.enc.json");
  assert.ok(storedRaw, "encrypted file uploaded to expected path");
  assert.equal(storedRaw.includes("云端图纸"), false, "remote WebDAV never receives plaintext");

  const pulled = await pullEncryptedBackup(config, { fetchImpl: mockFetch });
  assert.deepEqual(pulled, payload);

  // 使用错误口令拉取必须失败
  await assert.rejects(
    () => pullEncryptedBackup({ ...config, secret: "wrong-secret" }, { fetchImpl: mockFetch }),
    /解密失败/
  );
});

test("runLocalBackup rotates old backups and keeps only latest keepCount files", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pindou-backup-test-"));
  try {
    const dbFile = path.join(dir, "hub.db");
    const backupDir = path.join(dir, "backups");
    const keepCount = 3;
    const createdFiles = [];

    for (let i = 1; i <= 5; i++) {
      writeFileSync(dbFile, `sqlite-snapshot-v${i}`, "utf8");
      const result = runLocalBackup(dir, keepCount);
      assert.equal(result.ok, true);
      createdFiles.push(result.file);

      // 显式递增 mtime，确保跨平台文件系统排序确定性
      const t = new Date(1700000000000 + i * 10_000);
      utimesSync(path.join(backupDir, result.file), t, t);
    }

    const remaining = readdirSync(backupDir).filter((f) => /^hub-.+\.db$/.test(f));
    assert.equal(remaining.length, keepCount, "only keepCount backups remain");

    // 最旧的 2 份被清理，最新的 3 份保留
    assert.equal(remaining.includes(createdFiles[0]), false, "oldest backup #1 removed");
    assert.equal(remaining.includes(createdFiles[1]), false, "oldest backup #2 removed");
    assert.equal(remaining.includes(createdFiles[2]), true, "backup #3 kept");
    assert.equal(remaining.includes(createdFiles[3]), true, "backup #4 kept");
    assert.equal(remaining.includes(createdFiles[4]), true, "backup #5 kept");

    // 最新备份内容完整一致
    assert.equal(readFileSync(path.join(backupDir, createdFiles[4]), "utf8"), "sqlite-snapshot-v5");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
