import test from "node:test";
import assert from "node:assert/strict";
import { isObjectNotFoundError } from "../cloudflare/api/storage/r2.ts";

test("只有对象已不存在才算删除完成，其余含 not found / 404 的错误仍是错误", () => {
  for (const gone of ["Object not found", "NoSuchKey", "The specified key does not exist.", "object does not exist", new Error("Key not found")]) {
    assert.equal(isObjectNotFoundError(gone), true, String(gone));
  }
  for (const real of ["Bucket not found", "The specified bucket does not exist", "404 Not Found", "Route not found", "fetch failed", { message: "Not found" }, null]) {
    assert.equal(isObjectNotFoundError(real), false, JSON.stringify(real));
  }
});
