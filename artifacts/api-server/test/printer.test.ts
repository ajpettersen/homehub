// The 3D printer's rules (lib/printerRules.ts), which tablet reads it
// (lib/printerRelay.ts), its pushes (lib/parentAlertRules.ts), and that
// nothing anywhere can tell the printer to do anything. No database, no
// network. Run: pnpm --filter @workspace/api-server run test:printer
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import {
  CARD_GONE_MS, PRINT_NEWS_MS, WALL_FINISHED_MS, cleanAccessCode, cleanPrintName, cleanPrinterAddress, cleanPrinterReport,
  justFinished, nextPrinterStatus, printerCard, printerNews, tabletState, type PrinterStatus,
} from "../src/lib/printerRules";
import { LEASE_SILENT_MS, LEASE_STUCK_MS, RELAY_GAP_MS, forgetPrinterLease, holdsPrinter, printerAskedAt, resetPrinterRelayForTests, takeRelayAsk } from "../src/lib/printerRelay";
import { DEFAULT_PARENT_ALERT_PREFS, dedupeKey, planParentAlerts, prefsOrDefaults, printerAlert, pushPayload, type Device, type ParentAlertPrefs } from "../src/lib/parentAlertRules";

const MIN = 60_000;

// ── what a parent types ──────────────────────────────────────────────────────
assert.equal(cleanAccessCode(" 1a2b-3c4d "), "1a2b3c4d");
assert.equal(cleanAccessCode("00000000"), "zeros");
for (const bad of [null, 12345678, "", "short", "has spaces but is far too long", "abc;rm -r", "12345é78"]) assert.equal(cleanAccessCode(bad), null, String(bad));
assert.equal(cleanPrinterAddress(" 192.168.1.40 "), "192.168.1.40");
assert.equal(cleanPrinterAddress("172.20.0.9"), "172.20.0.9");
for (const bad of ["8.8.8.8", "127.0.0.1", "169.254.169.254", "172.32.0.1", "192.168.1.255", "192.168.1.0", "printer.local", "::1", "192.168.1.40:8883", "http://192.168.1.40", "0300.168.1.4", 5]) {
  assert.equal(cleanPrinterAddress(bad), null, String(bad));
}

// ── what the tablet says ─────────────────────────────────────────────────────
const JOB = "0123456789abcdef";
const OTHER_JOB = "fedcba9876543210";
assert.deepEqual(cleanPrinterReport({ link: "ok", serial: "01P00TEST000001", state: "printing", percent: 40, minutesLeft: 75, layer: 3, layers: 200, name: "dragon_v2.gcode.3mf", job: JOB, ip: "192.168.1.4", extra: 1 }), {
  link: "ok", serial: "01P00TEST000001",
  reading: { state: "printing", percent: 40, minutesLeft: 75, layer: 3, layers: 200, problem: null, name: "dragon v2", job: JOB },
});
for (const bad of [null, "ok", [], {}, { link: "root" }]) assert.equal(cleanPrinterReport(bad), null);
assert.deepEqual(cleanPrinterReport({ link: "ok", serial: "../x", state: "hacked" }), { link: "ok", serial: null, reading: null });
assert.equal(cleanPrinterReport({ link: "unreachable", state: "finished", serial: "01P00TEST000001" })!.reading, null, "only a connected tablet has a reading");
{
  const odd = cleanPrinterReport({ link: "ok", state: "printing", percent: 140, minutesLeft: -1, layer: 9, layers: 3, job: "12345", problem: "filament" })!.reading!;
  assert.deepEqual(odd, { state: "printing", percent: null, minutesLeft: null, layer: 9, layers: null, problem: null, name: null, job: null });
  assert.equal(cleanPrinterReport({ link: "ok", state: "help", problem: "<b>" })!.reading!.problem, "other");
  assert.equal(cleanPrinterReport({ link: "ok", state: "preparing", percent: 100 })!.reading!.percent, null, "the last print's 100%");
}
assert.equal(cleanPrintName("<img src=x> see https://evil.example/x now\u202e.stl"), "img src=x see now");
assert.equal([...cleanPrintName("x".repeat(500))!].length, 60);
assert.equal(cleanPrintName("\u200b "), null);

// ── one print, followed ──────────────────────────────────────────────────────
const t0 = Date.now() - 24 * 60 * MIN;
let status: PrinterStatus | null = null;
const say = (atMin: number, state: string | null, more: Record<string, unknown> = {}) => {
  const now = new Date(t0 + atMin * MIN);
  status = nextPrinterStatus(status, cleanPrinterReport({ link: "ok", ...(state ? { state } : {}), ...more })!, now);
  return printerNews(status, now.getTime()).map(news => news.what);
};
const start = () => { status = null; };

start();
assert.deepEqual(say(0, "finished"), [], "already done when first seen: nothing");
assert.equal(justFinished(status, t0), null);
assert.deepEqual(say(1, "finished"), []);
assert.deepEqual(say(10, "preparing", { job: JOB }), []);
assert.deepEqual(say(20, "printing", { job: JOB, percent: 10 }), []);
const began = status!.jobStartedAt!.getTime();
say(30, null, {});
assert.equal(status!.jobStartedAt!.getTime(), began, "a report with no reading changes nothing");
assert.deepEqual(say(60, "finished", { job: JOB }), ["done"]);
assert.ok(justFinished(status, t0 + 60 * MIN));
assert.equal(justFinished(status, t0 + 60 * MIN + WALL_FINISHED_MS), null, "the wall screen's is over");
const finishedAt = status!.finishedAt!.getTime();
for (const [at, state] of [[61, "finished"], [61.5, "printing"], [63, "finished"], [70, "idle"], [80, "finished"]] as const) {
  say(at, state, { job: JOB });
  assert.equal(status!.jobStartedAt!.getTime(), began, `${state} at ${at}: still the same print, so the same alert key`);
  if (state !== "printing") assert.ok(status!.finishedAt!.getTime() === finishedAt);
}
assert.deepEqual(printerNews(status!, finishedAt + PRINT_NEWS_MS), [], "half a day old: no longer news");
say(200, "preparing", { job: OTHER_JOB });
assert.notEqual(status!.jobStartedAt!.getTime(), began, "the next print");
assert.equal(status!.finishedAt, null);
assert.deepEqual(say(260, "finished", { job: OTHER_JOB }), ["done"]);

start();
say(0, "printing", { job: JOB });
assert.deepEqual(say(5, "help", { job: JOB, problem: "filament" }), ["help"]);
const firstHelp = status!.helpAt!.getTime();
assert.deepEqual(say(10, "printing", { job: JOB }), [], "carried on");
assert.deepEqual(say(20, "help", { job: JOB, problem: "filament" }), ["help"]);
assert.equal(status!.helpAt!.getTime(), firstHelp, "the same print's: the same key, so no second push");
assert.deepEqual(say(30, "failed", { job: JOB }), ["failed"]);

start();
say(0, "printing", { job: JOB });
assert.deepEqual(say(5, "cancelled", { job: JOB }), [], "someone stopped it: they know");
start();
say(0, "printing", { job: JOB });
assert.deepEqual(say(24 * 60, "finished", { job: JOB }), [], "found done after a day without a word: too old");
start();
say(0, "printing", { job: JOB });
assert.deepEqual(say(5, "finished", { job: OTHER_JOB }), [], "another print's finish that was never seen going");

// ── Home's card ──────────────────────────────────────────────────────────────
start();
assert.equal(printerCard(null, t0), null);
say(0, "idle");
assert.equal(printerCard(status, t0), null, "idle: no card");
say(1, "printing", { percent: 12, minutesLeft: 90, name: "boat.3mf" });
assert.deepEqual({ ...printerCard(status, t0 + MIN), at: "" }, { state: "printing", name: "boat", percent: 12, minutesLeft: 90, layer: null, layers: null, problem: null, at: "", stale: false });
assert.equal(printerCard(status, t0 + 10 * MIN)!.stale, true);
assert.equal(printerCard(status, t0 + MIN + CARD_GONE_MS), null, "a tablet that's off can't say it ended");
say(2, "finished");
assert.equal(printerCard(status, t0 + 2 * MIN), null, "done: no card");

// ── the pushes ───────────────────────────────────────────────────────────────
assert.equal(DEFAULT_PARENT_ALERT_PREFS.printer, true, "on by default");
{
  const alerts = (["done", "failed", "help"] as const).map(what => printerAlert({ householdId: 1, jobStartedAt: 5, what, problem: what === "help" ? "filament" : null }));
  assert.equal(new Set(alerts.map(alert => alert.key)).size, 3);
  for (const alert of alerts) {
    assert.match(alert.key, /^printer:1:5:(done|failed|help)$/);
    const payload = JSON.stringify(pushPayload(alert));
    assert.ok(!/boat|dragon|01P00|192\.168/.test(payload));
  }
  assert.ok(alerts[2].body.toLowerCase().includes("filament"));
  assert.equal(printerAlert({ householdId: 1, jobStartedAt: 5, what: "help", problem: "constructor" }).body, printerAlert({ householdId: 1, jobStartedAt: 5, what: "help" }).body);
  assert.equal(prefsOrDefaults({ kidsAsks: true }).printer, true, "a row from before 0158: on");
  const device = (subscriptionId: number, prefs: Partial<ParentAlertPrefs> = {}, extra: Partial<Device> = {}): Device => ({
    subscriptionId, householdId: 1, memberId: subscriptionId, prefs: { ...DEFAULT_PARENT_ALERT_PREFS, ...prefs }, quiet: false, ...extra,
  });
  const plan = (sent = new Set<string>()) => planParentAlerts({
    alerts: [alerts[0]], kidAsks: { grocery: [], reward: [] }, sent, lastKidsPush: new Map(), now: t0,
    devices: [device(1), device(2, { printer: false }), device(3, {}, { quiet: true }), device(4, {}, { householdId: 2 })],
  }).map(item => item.device.subscriptionId);
  assert.deepEqual(plan(), [1], "switched on, not in quiet hours, this household");
  assert.deepEqual(plan(new Set([dedupeKey(alerts[0].key, 1)])), [], "once each");
  const source = readFileSync("src/lib/parentAlertRules.ts", "utf8");
  assert.ok(!/printName|print_name/.test(source), "the push builder never sees a print's name");
}

// ── which tablet ─────────────────────────────────────────────────────────────
resetPrinterRelayForTests();
assert.equal(printerAskedAt(1), null);
assert.equal(takeRelayAsk(7, t0), true);
assert.equal(takeRelayAsk(7, t0 + 100), false);
assert.equal(takeRelayAsk(8, t0 + 100), true);
assert.equal(takeRelayAsk(7, t0 + RELAY_GAP_MS), true);
assert.equal(holdsPrinter(1, 7, null, t0), true);
assert.equal(printerAskedAt(1), t0);
assert.equal(holdsPrinter(1, 8, null, t0 + 1), false, "one at a time gets the code");
assert.equal(holdsPrinter(2, 8, null, t0 + 1), true, "another household's is its own");
assert.equal(holdsPrinter(1, 8, null, t0 + LEASE_SILENT_MS + 1), true, "the first went quiet");
assert.equal(holdsPrinter(1, 7, null, t0 + LEASE_SILENT_MS + 2), false);
for (let at = 0; at <= LEASE_STUCK_MS + MIN; at += MIN) holdsPrinter(1, 8, "unreachable", t0 + LEASE_SILENT_MS + 1 + at);
assert.equal(holdsPrinter(1, 7, null, t0 + LEASE_SILENT_MS + LEASE_STUCK_MS + MIN + 2), true, "the other can't reach it");
forgetPrinterLease(1);
assert.equal(holdsPrinter(1, 8, null, t0 + LEASE_SILENT_MS + LEASE_STUCK_MS + MIN + 3), true);
resetPrinterRelayForTests();

const tablet = (over: object) => tabletState({ paired: true, lastSeenAt: t0, askedAt: null, serverStartedAt: t0 - 60 * MIN, now: t0, ...over });
assert.equal(tablet({ paired: false }), "missing");
assert.equal(tablet({ askedAt: t0 - MIN }), "ready");
assert.equal(tablet({}), "old_app");
assert.equal(tablet({ serverStartedAt: t0 - MIN }), "checking");
assert.equal(tablet({ lastSeenAt: t0 - 10 * MIN }), "offline");

// ── watching only: nothing can tell the printer to do anything ───────────────
const root = path.resolve(process.cwd(), "../..");
const java = path.join(root, "artifacts/wall-screen-android/app/src/main/java/com/homehub/wall");
const strip = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"])\/\/.*$/gm, "$1");
/** Java as the compiler reads it: \uXXXX spelled out, comments gone, and a "/*" inside a string left alone so it can't hide code. */
const stripJava = (text: string) =>
  text
    .replace(/\\(?:\\|u+([0-9a-fA-F]{4}))/g, (all, hex?: string) => (hex ? String.fromCharCode(parseInt(hex, 16)) : all))
    .replace(/"""[\s\S]*?(?<!\\)"""|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, token => (token.startsWith("/") ? " " : token));
assert.equal(stripJava('a("/*"); b(); c("*/"); // d\n/* e */f'), 'a("/*"); b(); c("*/");  \n f');
assert.equal(stripJava("\\u002f\\u002a hidden \\u002a/ x"), "  x");
const mqtt = stripJava(readFileSync(path.join(java, "PrinterMqtt.java"), "utf8"));
/** PrinterMqtt.java without its comments and spacing: the only code that writes to the printer. */
const MQTT_SHA256 = "c8d69d65cfe64ab4529dad0c3644f3c10247d1ce2328e1c04cc08fdd65a68275";
const mqttHash = (code: string) => createHash("sha256").update(code.replace(/\s+/g, " ").trim()).digest("hex");
const ASK = '"{\\"pushing\\":{\\"sequence_id\\":\\"0\\",\\"command\\":\\"pushall\\",\\"version\\":1,\\"push_target\\":1}}"';
assert.ok(mqtt.includes(`static final String ASK = ${ASK};`), "the one message, exactly");
assert.equal(mqtt.match(/\bsend\(0x30\b/g)?.length, 1, "one publish");
assert.match(mqtt, /void askForStatus\(\) throws IOException \{\s*ByteArrayOutputStream body = new ByteArrayOutputStream\(\);\s*string\(body, request\);\s*body\.write\(ASK\.getBytes\(StandardCharsets\.UTF_8\)\);\s*send\(0x30, body\.toByteArray\(\)\);\s*\}/, "no way to pass in another message");
assert.deepEqual([...mqtt.matchAll(/\bsend\(([^,()]+),/g)].map(match => match[1]).filter(arg => arg !== "int type").sort(), ["0x10", "0x30", "0x82", "0xC0", "0xE0"], "sign in, ask, subscribe, still here, goodbye");
assert.equal(mqtt.match(/out\.write\(/g)?.length, 1, "one place writes to the printer");
assert.match(mqtt, /private void send\(int type, byte\[\] body\)/);
const COMMANDS = /project_file|gcode_line|gcode_file"\s*[,:)]\s*(?!\))|print_speed|ledctrl|ams_change_filament|ams_control|ams_filament_setting|unload_filament|"(?:stop|resume|pause|start|clean_print_error|set_ctt|calibration|extrusion_cali|xcam_control_set|ipcam_record_set|upgrade|firmware|get_access_code|get_version|start_push|set_accessories|skip_objects)"|ftps?:|rtsps?:|\b(?:990|322|6000)\b|jpeg|api\.bambulab|bambulab\.com/i;
const PRINTER_JAVA = ["PrinterFinder.java", "PrinterMqtt.java", "PrinterState.java", "PrinterTls.java", "PrinterWatch.java"];
/** Which file may do which thing; every Java file in the app is checked, not only the printer's. */
const ONLY_IN: Array<[RegExp, string[]]> = [
  // Anything that makes or names a connection. SocketTimeoutException is only a "nothing came".
  [/\bSSL\w+|\b\w*(?:Server|Local|Multicast|Web)Socket\w*|\bSocket(?:Factory|Channel|Impl)\w*|\w+SocketChannel|\w+SocketFactory|\bcreateSocket\b/, ["PrinterTls.java"]],
  [/\bnew\s+(?:[\w.]+\s*\.\s*)?Socket\b/, ["PrinterTls.java"]],
  [/\bSocket\b/, ["PrinterTls.java", "PrinterWatch.java"]],
  [/\bDatagram(?:Socket|Channel)\w*/, ["PrinterFinder.java", "SonosLan.java"]],
  // Ways to reach a class without writing its name, or to run something else.
  [/\bClass\s*\.\s*forName\b|\bjava\s*\.\s*lang\s*\.\s*(?:reflect|invoke)\b|\bloadClass\b|\w+ClassLoader\b|\bloadLibrary\b|\bProcessBuilder\b|\bRuntime\s*\.\s*getRuntime\b/, []],
  [/\b8883\b/, ["PrinterWatch.java"]],
  [/\bbblp\b|\/request"/, ["PrinterMqtt.java"]],
  [/\bPrinterMqtt\b/, ["PrinterMqtt.java", "PrinterWatch.java"]],
  [/\bPrinterTls\b/, ["PrinterTls.java", "PrinterWatch.java"]],
  [/\bPrinter(?:Finder|State)\b/, PRINTER_JAVA],
];
/** Everything wrong with these files, by name; empty when they can only watch. */
function watchOnlyProblems(files: Map<string, string>): string[] {
  const problems: string[] = [];
  let streams = 0;
  if (mqttHash(files.get("PrinterMqtt.java") ?? "") !== MQTT_SHA256) {
    problems.push(
      "PrinterMqtt.java changed. It is the only code that writes to the 3D printer, and HomeHub may only ever ask it for its status (the owner's rule). " +
        "Any edit needs a security review (kiosk-security-reviewer) first; only then update MQTT_SHA256 here, on purpose. " +
        `It is now ${mqttHash(files.get("PrinterMqtt.java") ?? "")}`,
    );
  }
  for (const [file, text] of files) {
    if (!file.endsWith(".java")) {
      problems.push(`${file}: only Java is read by this check, so nothing else may hold code`);
      continue;
    }
    if (/[\\/]/.test(file)) problems.push(`${file}: the app's code stays in one folder`);
    for (const [pattern, allowed] of ONLY_IN) if (pattern.test(text) && !allowed.includes(file)) problems.push(`${file}: ${pattern}`);
    if (!file.startsWith("Printer")) {
      if (/\\"(?:print|pushing|system|info|upgrade|camera|xcam)\\"\s*:/.test(text)) problems.push(`${file}: a printer message`);
      continue;
    }
    if (!PRINTER_JAVA.includes(file)) problems.push(`${file}: a new printer file; check it only watches, then list it`);
    // As the printer would get it: \" in Java is ".
    const plain = text.replace(/\\/g, "");
    const hit = COMMANDS.exec(plain);
    if (hit && !(file === "PrinterState.java" && hit[0].startsWith("gcode_file"))) problems.push(`${file}: ${hit[0]}`);
    if ((plain.match(/"command"/g)?.length ?? 0) !== (file === "PrinterMqtt.java" ? 1 : 0)) problems.push(`${file}: a command`);
    if (/\bLog\.|System\.(out|err)|printStackTrace|SharedPreferences|FileOutputStream|openFileOutput/.test(text)) problems.push(`${file}: a log or a file`);
    streams += text.match(/getOutputStream/g)?.length ?? 0;
    if (file === "PrinterWatch.java" && !text.includes("new PrinterMqtt(open.socket.getInputStream(), open.socket.getOutputStream(), open.serial)")) problems.push("PrinterWatch.java: the stream goes elsewhere");
  }
  if (streams !== 1) problems.push(`${streams} ways to write to the printer`);
  return problems;
}
/** Every file the app is built from except pictures and layouts, by its path under the app's one package; folders below included. */
const main = path.join(root, "artifacts/wall-screen-android/app/src/main");
const NOT_CODE = /^(?:AndroidManifest\.xml|res[\\/].+\.(?:xml|png|webp|jpg|ttf|otf|ogg)|resources[\\/]printer[\\/]bambu-ca\.pem)$/;
const app = new Map(
  readdirSync(main, { recursive: true, withFileTypes: true })
    .filter(entry => !entry.isDirectory())
    .map(entry => path.join(entry.parentPath, entry.name))
    .filter(file => !NOT_CODE.test(path.relative(main, file)))
    .map(file => [path.relative(java, file), file.endsWith(".java") ? stripJava(readFileSync(file, "utf8")) : ""]),
);
assert.ok(app.size > 20 && PRINTER_JAVA.every(file => app.has(file)));
// main is all that goes in the app: no other source folders and no libraries.
assert.deepEqual(readdirSync(path.dirname(main)).filter(name => !name.startsWith(".")).sort(), ["androidTest", "main", "test"]);
const gradle = strip(readFileSync(path.join(main, "../../build.gradle"), "utf8"));
assert.ok(!/sourceSets|srcDirs?\b|externalNativeBuild|\b(?:implementation|api|compileOnly|runtimeOnly|debugImplementation|releaseImplementation)\b\s*[("']/.test(gradle), "the app has no other code or libraries");
assert.deepEqual(watchOnlyProblems(app), []);
// …and it does catch one: a command slipped into any of these places fails.
const slipped = (file: string, line: string) => watchOnlyProblems(new Map(app).set(file, `${app.get(file) ?? ""}\n${line}`));
for (const command of ["pause", "stop", "resume", "gcode_line", "print_speed", "ledctrl", "project_file", "something_new"]) {
  assert.ok(slipped("PrinterWatch.java", `String x = "{\\"print\\":{\\"command\\":\\"${command}\\"}}";`).length > 0, command);
}
assert.ok(slipped("PrinterWatch.java", "OutputStream raw = open.socket.getOutputStream();").length > 0);
assert.ok(slipped("RelayService.java", `String x = "{\\"print\\":{\\"command\\":\\"pause\\"}}";`).length > 0);
assert.ok(slipped("RelayService.java", "SSLSocket s = null;").length > 0);
assert.ok(slipped("BambuControl.java", "new PrinterMqtt(in, out, serial);").length > 0);
assert.ok(slipped("PrinterControl.java", "").length > 0);
// The security reviewer's four ways past an earlier version of this check (each is a real change to the app).
const changed = (file: string, change: (code: string) => string) => watchOnlyProblems(new Map(app).set(file, stripJava(change(app.get(file) ?? ""))));
const PAUSE_IN_BITS = '("{\\"pri" + "nt\\":{\\"comm" + "and\\":\\"pa" + "use\\"}}").getBytes(StandardCharsets.UTF_8)';
const lastBrace = (code: string, more: string) => code.replace(/\}\s*$/, `${more}\n}`);
const SOCKET_CLASS = `package com.homehub.wall.x; final class Lamp { void go(javax.net.ssl.SSLSocket s) throws Exception { s.getOutputStream().write(${PAUSE_IN_BITS}); } }`;
const caught = (problems: string[], why: RegExp) => assert.ok(problems.some(problem => why.test(problem)), `${why} not in ${JSON.stringify(problems)}`);
caught(changed("PrinterMqtt.java", code => lastBrace(code, `void more() throws IOException { send((0x30), ${PAUSE_IN_BITS}); }`)), /security review/);
caught(changed("PrinterMqtt.java", code => lastBrace(code, "static void more(OutputStream o) throws IOException { new java.io.DataOutputStream(o).writeByte(0x30); }")), /security review/);
caught(changed("x/Lamp.java", () => SOCKET_CLASS), /^x\/Lamp\.java: .*(?:SSL|one folder)/);
caught(changed("x/Lamp.java", () => SOCKET_CLASS), /SSL/);
caught(changed("Lamp.kt", () => SOCKET_CLASS), /^Lamp\.kt: only Java/);
caught(changed("../../../../kotlin/Lamp.kt", () => SOCKET_CLASS), /only Java/);
// A connection made in any file that isn't on the list, however it's written.
for (const made of ["new Socket(a, 1);", "new java.net.Socket(a, 1);", "SocketFactory.getDefault();", "SocketChannel.open();", "new ServerSocket(1);", "SSLContext.getDefault();", "new DatagramSocket();", 'Class.forName("java.net.Soc" + "ket");', 'String a = "/*"; new Socket(b, 1); String c = "*/";', "new S\\u006fcket(a, 1);"]) {
  assert.ok(changed("RelayService.java", code => `${code}\n${made}`).length > 0, made);
}
assert.equal(changed("PrinterMqtt.java", code => `${code}\n// a comment is fine`).length, 0);
assert.equal(app.get("PrinterWatch.java")!.match(/askForStatus\(\)/g)?.length, 1);
const tls = stripJava(readFileSync(path.join(java, "PrinterTls.java"), "utf8"));
assert.ok(!/HostnameVerifier|ALLOW_ALL/.test(tls));
// Every checkServerTrusted either throws or has checked Bambu's authorities and the serial number.
assert.match(tls, /authorities\.checkServerTrusted\(chain, authType\);\s*String found = serialOn\(chain\[0\]\);\s*if \(found == null \|\| \(serial != null && !serial\.equals\(found\)\)\) throw/);

const src = path.join(root, "artifacts/api-server/src");
const read = (file: string) => strip(readFileSync(path.join(src, file), "utf8"));
const serverFiles = readdirSync(src, { recursive: true, encoding: "utf8" }).filter(file => file.endsWith(".ts"));
const printerFiles = serverFiles.filter(file => /printer/i.test(path.basename(file))).sort();
assert.deepEqual(printerFiles, ["lib/printerRelay.ts", "lib/printerRules.ts", "lib/printerStore.ts", "routes/kioskPrinter.ts", "routes/printer.ts", "routes/printerRelayDevice.ts"]);
for (const file of printerFiles) {
  const hit = /pushall|mqtt|tls\.connect|net\.connect|fetch\(|bambulab\.com/i.exec(read(file));
  assert.ok(!hit, `${file}: the server never talks to the printer (${hit?.[0]})`);
}
// Only these know the code; only the relay's route may hand it out.
const openers = serverFiles.filter(file => /\bloadPrinter\b/.test(read(file))).sort();
assert.deepEqual(openers, ["lib/printerStore.ts", "routes/printerRelayDevice.ts"]);
const routes = [...read("routes/printer.ts").matchAll(/router\.(\w+)\("([^"]+)"/g), ...read("routes/kioskPrinter.ts").matchAll(/router\.(\w+)\("([^"]+)"/g), ...read("routes/printerRelayDevice.ts").matchAll(/router\.(\w+)\("([^"]+)"/g)].map(match => `${match[1]} ${match[2]}`);
assert.deepEqual(routes, ["get /printer/connection", "post /printer/connection", "delete /printer/connection", "get /printer/status", "get /kiosk/printer", "post /relay/printer"]);
// Homie and the assistant don't have it (that comes later, if the owner asks).
for (const file of serverFiles.filter(file => /voice/i.test(file) || file === "routes/ai.ts" || file === "lib/aiLiveContext.ts")) {
  assert.ok(!/printer(Store|Rules|Relay|_status|Status)/.test(read(file)), `${file} reads the printer`);
}
console.log("printer: ok");
