import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  actionsOf,
  attentionOf,
  keySweepInProgress,
  shortSignature,
  type AttentionKind,
  type SeatJudgement,
} from "@/lib/transfer/attention";
import type { OperationRecord } from "@/lib/transfer/journal";
import { PHASE_LINES } from "@/lib/transfer/progress";

const SIGNATURE = "5".repeat(88);

const record = (overrides: Partial<OperationRecord> = {}): OperationRecord => ({
  id: "op1",
  kind: "withdraw",
  atoms: "5000000",
  step: "withdraw",
  sends: [],
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});

const pendingSeat = {
  state: "pending" as const,
  at: "2026-10-25T10:00:00.000Z",
  id: "seat1",
  before: "0",
  signature: SIGNATURE,
  lastValidBlockHeight: 500,
};

const kindOf = (seat: SeatJudgement | null, rec = record({ seat: pendingSeat })): AttentionKind =>
  attentionOf(rec, seat).kind;

describe("which records offer Dismiss", () => {
  it("only a rollup send read as absent past its blockhash is not-landed, and only that offers Dismiss", () => {
    const judgements: Array<SeatJudgement | null> = [
      "landed",
      "failed",
      "pending",
      "not-seen",
      "unknown",
      null,
    ];
    const dismissable = judgements.filter((seat) =>
      actionsOf(attentionOf(record({ seat: pendingSeat }), seat)).includes("dismiss"),
    );
    expect(dismissable).toEqual(["not-seen"]);
  });

  it("shows a send whose status cannot be read as unknown, with no Dismiss", () => {
    const attention = attentionOf(record({ seat: pendingSeat }), "unknown");
    expect(attention.kind).toBe("unknown");
    expect(attention.signature).toBe(SIGNATURE);
    expect(actionsOf(attention)).toEqual(["copy-signature"]);
  });

  it("shows a send that may still land as waiting, with the signature to copy and no Dismiss", () => {
    const attention = attentionOf(record({ seat: pendingSeat }), "pending");
    expect(attention.kind).toBe("waiting");
    expect(actionsOf(attention)).toEqual(["copy-signature"]);
  });

  it("never judges a record with no pending rollup send as not-landed or unknown", () => {
    const solanaOnly = record({
      sends: [
        {
          signature: "sig",
          lastValidBlockHeight: 10,
          at: 1,
          before: "0",
          moved: "5000000",
        },
      ],
    });
    for (const seat of ["not-seen", "unknown"] as const) {
      expect(kindOf(seat, solanaOnly)).toBe("waiting");
      expect(actionsOf(attentionOf(solanaOnly, seat))).not.toContain("dismiss");
    }
  });

  it("does not judge a landed seat send even when told it is absent", () => {
    const landed = record({ seat: { ...pendingSeat, state: "landed" } });
    expect(kindOf("not-seen", landed)).toBe("waiting");
  });

  it("offers only Resume for a record with no signature yet", () => {
    expect(actionsOf(attentionOf(record(), null))).toEqual(["resume"]);
  });

  it("names a return to the wallet as such", () => {
    expect(attentionOf(record({ step: "return" }), null).operation).toBe("return");
    expect(attentionOf(record({ kind: "deposit", step: "deposit" }), null).operation).toBe(
      "deposit",
    );
  });
});

describe("no record is left without a way forward", () => {
  const sends = [
    {
      signature: "sig",
      lastValidBlockHeight: 10,
      at: 1,
      before: "0",
      moved: "5000000",
    },
  ];
  const judgements: Array<SeatJudgement | null> = [
    null,
    "landed",
    "failed",
    "pending",
    "not-seen",
    "unknown",
  ];
  const shapes: Array<[string, Partial<OperationRecord>]> = [
    ["deposit, nothing sent", { kind: "deposit", step: "deposit" }],
    ["deposit, move sent", { kind: "deposit", step: "deposit", sends }],
    ["deposit, seat send pending", { kind: "deposit", step: "deposit", sends, seat: pendingSeat }],
    [
      "deposit, seat landed",
      { kind: "deposit", step: "deposit", sends, seat: { ...pendingSeat, state: "landed" } },
    ],
    ["withdraw, nothing sent", { kind: "withdraw" }],
    ["withdraw, seat send pending", { kind: "withdraw", seat: pendingSeat }],
    ["withdraw, exit sent", { kind: "withdraw", sends }],
    ["return, exit sent", { kind: "withdraw", step: "return", sends }],
  ];
  const forward = ["resume", "return", "dismiss"];

  it.each(shapes.flatMap(([name, shape]) => judgements.map((j) => [name, shape, j] as const)))(
    "%s judged %s has a way forward, or only time or support can settle it",
    (_name, shape, judgement) => {
      const attention = attentionOf(record(shape), judgement);
      const actions = actionsOf(attention);
      const settlesByTime = attention.kind === "waiting" && record(shape).seat?.state === "pending";
      const needsSupport = attention.kind === "unknown";
      expect(
        actions.some((action) => forward.includes(action)) || settlesByTime || needsSupport,
      ).toBe(true);
    },
  );

  it("offers a staged deposit stranded in the deposit key's rollup balance only to try again, never to return", () => {
    const staged = sends.flatMap((send) => [
      { ...send, signature: "fund", leg: "fund" as const, status: "finalized" as const },
      { ...send, signature: "move", leg: "move" as const, status: "confirmed" as const },
    ]);
    const stranded = record({
      kind: "deposit",
      step: "deposit",
      sends: staged,
      depositKey: "key",
      stranded: true,
    });
    const attention = attentionOf(stranded, null, [stranded]);
    expect(attention).toMatchObject({ staged: true, stranded: true, returnable: false });
    expect(actionsOf(attention)).toContain("resume");
    expect(actionsOf(attention)).not.toContain("return");
    const unsent = record({ ...stranded, stranded: undefined });
    expect(actionsOf(attentionOf(unsent, null, [unsent]))).toContain("return");
  });

  it("offers a staged deposit whose move landed only to try again, never to return", () => {
    const staged = record({
      kind: "deposit",
      step: "deposit",
      depositKey: "key",
      sends: sends.flatMap((send) => [
        { ...send, signature: "fund", leg: "fund" as const, status: "finalized" as const },
        { ...send, signature: "move", leg: "move" as const, status: "finalized" as const },
      ]),
    });
    const open = attentionOf(staged, null, [staged]);
    expect(actionsOf(open)).toContain("return");
    const moved = attentionOf(staged, null, [staged], true);
    expect(moved).toMatchObject({ staged: true, resumable: true, returnable: false });
    expect(actionsOf(moved)).toContain("resume");
    expect(actionsOf(moved)).not.toContain("return");
  });

  it("offers a deposit that already landed in the seat only to finish, never to return", () => {
    const landed = record({
      kind: "deposit",
      step: "deposit",
      sends,
      seat: { ...pendingSeat, state: "landed" },
    });
    expect(actionsOf(attentionOf(landed, null, [landed]))).toContain("resume");
    expect(actionsOf(attentionOf(landed, null, [landed]))).not.toContain("return");
  });

  it("offers a deposit behind a return in progress nothing but its signature; the return carries on", () => {
    const deposited = record({ id: "d1", kind: "deposit", step: "deposit", sends });
    const returning = record({ id: "d1.return", kind: "withdraw", step: "return", sends });
    const all = [deposited, returning];
    const behind = actionsOf(attentionOf(deposited, null, all));
    expect(behind).not.toContain("resume");
    expect(behind).not.toContain("return");
    expect(actionsOf(attentionOf(returning, null, all))).toContain("resume");
  });

  it("offers Return to wallet only for a deposit that is not still settling", () => {
    const returnable = shapes.flatMap(([name, shape]) =>
      judgements
        .filter((j) => attentionOf(record(shape), j).returnable)
        .map(() => name.split(",")[0]),
    );
    expect(new Set(returnable)).toEqual(new Set(["deposit"]));
  });
});

describe("no path offers a resend", () => {
  const everyKind: AttentionKind[] = ["waiting", "not-landed", "unknown"];

  it("lets a record offer copy and dismiss and nothing else", () => {
    for (const kind of everyKind) {
      const actions = actionsOf({
        id: "x",
        kind,
        operation: "deposit",
        atoms: "1",
        signature: "s",
        resumable: true,
        returnable: true,
        returnOnly: false,
        awaitingAnswer: false,
        keyed: false,
        staged: false,
        stranded: false,
      });
      for (const action of actions) {
        expect(["copy-signature", "dismiss", "resume", "return"]).toContain(action);
      }
    }
  });

  const read = (...parts: string[]) =>
    readFileSync(path.join(import.meta.dirname, "../../src", ...parts), "utf8");

  it("keeps every UI file away from the calls that send a transaction", () => {
    const forbidden =
      /sendRawTransaction|sendJournaled|sentOnRollup|signedAndRecordedOnRollup|recordThenBroadcast|shuttleToWallet/;
    for (const file of ["TransferRecords.tsx", "FundsSection.tsx"]) {
      expect(read("components", file)).not.toMatch(forbidden);
    }
    expect(read("components", "TransferRecords.tsx")).not.toMatch(/returnToWallet/);
    expect(read("lib", "transfer", "attention.ts")).not.toMatch(forbidden);
  });

  it("reaches the transfer flows only through deposit, withdraw and dismiss", () => {
    const flows = read("components", "FundsSection.tsx");
    const used = [...flows.matchAll(/from "@\/lib\/transfer\/(\w+)"/g)].map((found) => found[1]);
    for (const name of used) {
      expect([
        "amount",
        "deposit",
        "depositKeyStore",
        "depositSponsor",
        "dismiss",
        "journal",
        "keyPrivacy",
        "keyReturn",
        "keySweep",
        "keyedWithdrawal",
        "leftover",
        "mainnetEnv",
        "operation",
        "outcomeCopy",
        "progress",
        "resume",
        "returnToWallet",
        "solanaRpc",
        "sponsoredDeposit",
        "storageGuard",
        "tokenAccounts",
        "withdraw",
      ]).toContain(name);
    }
  });
});

describe("a build with deposits off reaches no transfer flow from the UI", () => {
  const sourceFiles = (directory: string): string[] =>
    readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory()
        ? sourceFiles(path.join(directory, entry.name))
        : /\.(ts|tsx)$/.test(entry.name)
          ? [path.join(directory, entry.name)]
          : [],
    );
  const root = path.join(import.meta.dirname, "../../src");
  const flowImport =
    /from "(?:@\/lib|\.\.?(?:\/\.\.)*\/lib|\.\.?)\/(?:transfer\/(?:deposit|withdraw|dismiss|returnToWallet|mainnetEnv|operation|progress|outcomeCopy)|rollup\/ownerSend)"/;

  it("imports the flows statically from FundsSection and nowhere in the UI", () => {
    const importers = sourceFiles(path.join(root, "components")).filter((file) =>
      flowImport.test(readFileSync(file, "utf8").replace(/import type[\s\S]*?;/g, "")),
    );
    expect(importers.map((file) => path.basename(file))).toEqual(["FundsSection.tsx"]);
  });

  it("loads FundsSection only behind the build-time switch", () => {
    const terminal = readFileSync(path.join(root, "components/Terminal.tsx"), "utf8");
    expect(terminal).not.toMatch(/import \{[^}]*\} from "@\/components\/FundsSection"/);
    expect(terminal).toMatch(
      /process\.env\.NEXT_PUBLIC_DEPOSITS === "on"\s*\?\s*lazy\(\(\) => import\("@\/components\/FundsSection"\)\)\s*:\s*null/,
    );
  });

  it("still shows the record of an unfinished transfer, with no engine", () => {
    const terminal = readFileSync(path.join(root, "components/Terminal.tsx"), "utf8");
    expect(terminal).toMatch(/<TransferRecords owner=\{[^}]*\} engine=\{null\} \/>/);
  });
});

describe("progress lines", () => {
  it("has one line for each phase of a step", () => {
    expect(Object.keys(PHASE_LINES)).toEqual(["preparing", "approve", "sending", "finality"]);
  });
});

describe("shortSignature", () => {
  it("keeps the ends of a long signature and a short one whole", () => {
    expect(shortSignature(SIGNATURE)).toBe("55555555...55555555");
    expect(shortSignature("abc")).toBe("abc");
  });
});

describe("the line for the deposit key's return of spare SOL", () => {
  const sweep = (sends: OperationRecord["sends"] = []) =>
    record({ id: "op1.sweep", step: "sweep", sends });

  it("is absent without a sweep record, and shows with one", () => {
    expect(keySweepInProgress([])).toBeNull();
    expect(keySweepInProgress([record()])).toBeNull();
    expect(keySweepInProgress([record(), sweep()])).toEqual({ signature: undefined });
  });

  it("carries the latest signature once one was sent", () => {
    const send = {
      signature: SIGNATURE,
      lastValidBlockHeight: 10,
      at: 1,
      before: "0",
      moved: "0",
    };
    expect(keySweepInProgress([sweep([send])])).toEqual({ signature: SIGNATURE });
  });
});
