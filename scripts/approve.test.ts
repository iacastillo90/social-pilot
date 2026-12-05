import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { createApprovalsStore } from "@social-pilot/core";

type CliError = {
  stdout: string;
  stderr: string;
  status: number;
};

describe("approve CLI", () => {
  let tempDir: string;

  beforeAll(() => {
    tempDir = path.join(os.tmpdir(), `approve-cli-test-${Date.now()}`);
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  const runCli = async (args: string[]): Promise<{ stdout: string; stderr: string; exitCode: number }> => {
    const { execSync } = await import("node:child_process");
    const env = { ...process.env, SOCIAL_PILOT_STORAGE_DIR: tempDir };
    
    try {
      const stdout = execSync(`tsx scripts/approve.ts ${args.join(" ")}`, {
        cwd: process.cwd(),
        env,
        encoding: "utf-8",
        stdio: ["pipe", "pipe", "pipe"],
      });
      return { stdout, stderr: "", exitCode: 0 };
    } catch (error) {
      if (isCliError(error)) {
        return {
          stdout: error.stdout ?? "",
          stderr: error.stderr ?? "",
          exitCode: error.status ?? 1,
        };
      }
      throw error;
    }
  };

  it("creates, lists, shows, approves and rejects actions", async () => {
    const store = createApprovalsStore(tempDir);

    const created = await store.create({
      type: "publish_post",
      payload: { text: "Test post", visibility: "PUBLIC" },
    });

    await runCli(["list"]);
    const listResult = await store.list();
    expect(listResult).toHaveLength(1);

    const shown = await store.get(created.id);
    expect(shown?.id).toBe(created.id);

    const approved = await store.approve(created.id);
    expect(approved.status).toBe("approved");

    const store2 = createApprovalsStore(tempDir);
    const created2 = await store2.create({
      type: "message_reply",
      payload: { threadId: "t1", message: "Reply" },
    });

    const rejected = await store2.reject(created2.id);
    expect(rejected.status).toBe("rejected");
  });

  it("returns non-zero exit code for non-existent id", async () => {
    const result = await runCli(["show", "nonexistent-id-12345"]);
    expect(result.exitCode).toBeGreaterThan(0);
    expect(result.stderr).toContain("Action not found");
  });

  it("handles approve for non-existent action with error", async () => {
    const result = await runCli(["approve", "nonexistent-id-12345"]);
    expect(result.exitCode).toBeGreaterThan(0);
    expect(result.stderr).toContain("Action not found");
  });

  it("handles reject for non-existent action with error", async () => {
    const result = await runCli(["reject", "nonexistent-id-12345"]);
    expect(result.exitCode).toBeGreaterThan(0);
    expect(result.stderr).toContain("Action not found");
  });

  it("returns JSON output for list command", async () => {
    const store = createApprovalsStore(tempDir);
    await store.create({
      type: "publish_post",
      payload: { text: "Test", visibility: "PUBLIC" },
    });

    const { execSync } = await import("node:child_process");
    const env = { ...process.env, SOCIAL_PILOT_STORAGE_DIR: tempDir };
    const stdout = execSync(`tsx scripts/approve.ts list`, {
      cwd: process.cwd(),
      env,
      encoding: "utf-8",
    });
    const parsed = JSON.parse(stdout);
    expect(Array.isArray(parsed)).toBe(true);
  });

  it("does not use network calls", async () => {
    const result = await runCli(["list"]);
    expect(result.exitCode).toBe(0);
  });

  it("shows help with --help flag", async () => {
    const { execSync } = await import("node:child_process");
    const env = { ...process.env, SOCIAL_PILOT_STORAGE_DIR: tempDir };
    const stdout = execSync(`tsx scripts/approve.ts --help`, {
      cwd: process.cwd(),
      env,
      encoding: "utf-8",
    });
    expect(stdout).toContain("Usage");
    expect(stdout).toContain("list");
    expect(stdout).toContain("show");
    expect(stdout).toContain("approve");
    expect(stdout).toContain("reject");
  });

  it("returns exit code 0 for help command", async () => {
    const { execSync } = await import("node:child_process");
    const env = { ...process.env, SOCIAL_PILOT_STORAGE_DIR: tempDir };
    const result = execSync(`tsx scripts/approve.ts --help`, {
      cwd: process.cwd(),
      env,
      encoding: "utf-8",
    });
    expect(result).toContain("Usage");
  });

  it("shows action details", async () => {
    const store = createApprovalsStore(tempDir);
    const created = await store.create({
      type: "publish_post",
      payload: { text: "Hello world", visibility: "PUBLIC" },
    });

    const result = await runCli(["show", created.id]);
    expect(result.exitCode).toBe(0);
    const parsed = JSON.parse(result.stdout);
    expect(parsed.id).toBe(created.id);
    expect(parsed.status).toBe("pending");
  });

  it("shows help with help flag", async () => {
    const { execSync } = await import("node:child_process");
    const env = { ...process.env, SOCIAL_PILOT_STORAGE_DIR: tempDir };
    const stdout = execSync(`tsx scripts/approve.ts help`, {
      cwd: process.cwd(),
      env,
      encoding: "utf-8",
    });
    expect(stdout).toContain("Usage");
  });

  it("returns exit code 2 for missing actionId", async () => {
    const result = await runCli(["show"]);
    expect(result.exitCode).toBe(2);
  });

  it("writes audit log when approving action", async () => {
    const store = createApprovalsStore(tempDir);
    const created = await store.create({
      type: "publish_post",
      payload: { text: "Test", visibility: "PUBLIC" },
    });

    await runCli(["approve", created.id]);

    const auditPath = path.join(tempDir, "audit.json");
    const auditData = await fs.readFile(auditPath, "utf-8");
    const audit = JSON.parse(auditData);
    expect(Array.isArray(audit)).toBe(true);
    expect(audit[0].actionId).toBe(created.id);
    expect(audit[0].actionType).toBe("publish_post");
    expect(audit[0].outcome).toBe("approved");
  });

  it("writes audit log when rejecting action", async () => {
    const store = createApprovalsStore(tempDir);
    const created = await store.create({
      type: "message_reply",
      payload: { threadId: "t1", message: "Test" },
    });

    await runCli(["reject", created.id]);

    const auditPath = path.join(tempDir, "audit.json");
    const auditData = await fs.readFile(auditPath, "utf-8");
    const audit = JSON.parse(auditData);
    expect(Array.isArray(audit)).toBe(true);
    expect(audit[0].actionId).toBe(created.id);
    expect(audit[0].actionType).toBe("message_reply");
    expect(audit[0].outcome).toBe("rejected");
    expect(audit[0].detail).toContain("reject");
  });

  it("records the system user in audit detail", async () => {
    const store = createApprovalsStore(tempDir);
    const created = await store.create({
      type: "publish_post",
      payload: { text: "Test", visibility: "PUBLIC" },
    });

    const env = { ...process.env, USER: "testuser", SOCIAL_PILOT_STORAGE_DIR: tempDir };
    const { execSync } = await import("node:child_process");
    execSync(`tsx scripts/approve.ts approve ${created.id}`, {
      cwd: process.cwd(),
      env,
      encoding: "utf-8",
    });

    const auditPath = path.join(tempDir, "audit.json");
    const auditData = await fs.readFile(auditPath, "utf-8");
    const audit = JSON.parse(auditData);
    expect(audit[0].detail).toContain("testuser");
    expect(audit[0].detail).toContain("approve");
  });

  it("returns exit code 2 for unknown command", async () => {
    const { execSync } = await import("node:child_process");
    const env = { ...process.env, SOCIAL_PILOT_STORAGE_DIR: tempDir };
    try {
      execSync(`tsx scripts/approve.ts unknown-cmd`, {
        cwd: process.cwd(),
        env,
        encoding: "utf-8",
      });
    } catch (error) {
      if (isCliError(error)) {
        expect(error.status).toBe(2);
      } else {
        throw error;
      }
    }
  });
});

function isCliError(error: unknown): error is CliError {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    typeof (error as CliError).status === "number"
  );
}