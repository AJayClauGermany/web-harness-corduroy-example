import assert from "node:assert/strict";
import test from "node:test";
import { closePage, firstPolicy, mustReach, reaches } from "../src/lib/reach.js";

test("the built page's policy runs its own scripts and names no host for pictures", () => {
  const policy = Object.fromEntries(
    firstPolicy(["'sha256-abc='"])
      .split("; ")
      .map((directive) => directive.split(/ (.*)/)),
  );
  assert.equal(policy["default-src"], "'none'");
  assert.match(policy["script-src"], /'sha256-abc='/);
  assert.doesNotMatch(policy["script-src"], /'unsafe-inline'|'unsafe-eval'|https:(?!\/\/cdn)/);
  assert.equal(policy["img-src"], "data: blob:");
});

test("a page is closed once, to all but the origins it was given", () => {
  const head = [];
  const page = { createElement: () => ({}), head: { append: (element) => head.push(element) } };
  assert.ok(reaches("https://anywhere.test/"), "a page is open until a session starts");
  const hosts = closePage(
    ["https://a.test/v1", "https://a.test/v2", "http://localhost:11434/v1", "https://*.hf.co"],
    page,
  );
  assert.deepEqual(hosts, ["a.test", "http://localhost:11434", "*.hf.co"]);
  assert.equal(head[0].httpEquiv, "Content-Security-Policy");
  assert.equal(
    head[0].content,
    "connect-src 'self' data: blob: https://a.test http://localhost:11434 https://*.hf.co",
  );
  mustReach("https://a.test/v1/chat/completions");
  assert.throws(() => mustReach("https://b.test/"), /closed to b\.test.*Reload/);
  assert.ok(!reaches("http://a.test/"));
  assert.equal(closePage(["https://b.test"], page), undefined);
  assert.ok(!reaches("https://b.test/"));
  assert.equal(head.length, 1);
});
