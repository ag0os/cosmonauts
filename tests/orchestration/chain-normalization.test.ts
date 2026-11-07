import { describe, expect, test, vi } from "vitest";
import { AgentRegistry } from "../../lib/agents/resolver.ts";
import type { AgentDefinition } from "../../lib/agents/types.ts";
import { normalizeChain } from "../../lib/orchestration/chain-normalization.ts";
import { parseChain } from "../../lib/orchestration/chain-parser.ts";
import { runStage } from "../../lib/orchestration/chain-runner.ts";
import { selectChain } from "../../lib/orchestration/chain-selection.ts";
import { compileChainToGraph } from "../../lib/orchestration/durable-chain-compiler.ts";
import type { ChainConfig, ChainStage } from "../../lib/orchestration/types.ts";

const definition: AgentDefinition = {
	id: "spec-writer-pro", domain: "studio", description: "Independent consumer",
	instructions: { kind: "inline", content: "Write specifications." },
	model: "test/model", capabilities: [], tools: "none", extensions: [], skills: [],
	projectContext: false, session: "ephemeral", loop: false,
};
const registry = new AgentRegistry([definition]);
const config = (steps: ChainConfig["steps"]): ChainConfig => ({ steps, projectRoot: "/tmp", registry, domainContext: "studio" });

describe("declared chain normalization", () => {
	test("parses topology without knowing agents or lifecycles", () => {
		expect(parseChain("spec-writer-pro -> stranger[2]")).toEqual([
			{ name: "spec-writer-pro" },
			{ kind: "parallel", stages: [{ name: "stranger" }, { name: "stranger" }], syntax: { kind: "fanout", role: "stranger", count: 2 } },
		]);
	});
	test("resolves a multi-hyphen declared agent and gives repeated occurrences unique ids", () => {
		const result = normalizeChain(config(selectChain("spec-writer-pro", []).steps));
		expect(result.ok).toBe(true);
		if (!result.ok) throw new Error("Unexpected failure");
		expect(result.stages[0]).toMatchObject({ declarationId: "studio/spec-writer-pro", purpose: { kind: "default" }, completionPolicy: { kind: "once" }, model: "test/model" });
		const repeated = normalizeChain(config(parseChain("spec-writer-pro[2]")));
		if (!repeated.ok) throw new Error("Unexpected failure");
		const group = repeated.stages[0];
		if (!group || !("kind" in group)) throw new Error("Expected parallel step");
		expect(new Set(group.stages.map(stage => stage.stageId)).size).toBe(2);
	});
	test("reports duplicate, invalid and missing target ids as typed errors", () => {
		const result = normalizeChain(config([
			{ name: definition.id, stageId: "same" },
			{ name: definition.id, stageId: "same" },
		]));
		expect(result).toMatchObject({ ok: false, errors: [{ code: "stage-id" }] });
		expect(normalizeChain(config([{ name: definition.id, stageId: "Invalid_id" }]))).toMatchObject({ ok: false, errors: [{ code: "stage-id" }] });
		expect(normalizeChain(config([{ name: definition.id, purpose: { kind: "plan-revision", targetStageIds: ["missing"] } }]))).toMatchObject({ ok: false, errors: [{ code: "target" }] });
	});
	test("rejects an unknown declaration before execution", () => {
		expect(normalizeChain(config([{ name: "missing" }]))).toMatchObject({ ok: false, errors: [{ code: "declaration" }] });
	});
	test("requires explicit loop policy including direct runStage", async () => {
		const stage = { name: definition.id, loop: true };
		expect(normalizeChain(config([stage]))).toMatchObject({ ok: false, errors: [{ code: "completion" }] });
		const spawn = vi.fn();
		await expect(runStage(stage, config([stage]), { spawn, dispose() {} })).rejects.toThrow("explicit state completion policy");
		expect(spawn).not.toHaveBeenCalled();
	});
	test("wraps boolean completion, preserves non-loop inline routing, and rejects conflicting policies", async () => {
		const check = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
		const stage: ChainStage = { name: definition.id, loop: true, completionCheck: check };
		const result = normalizeChain(config([stage]));
		if (!result.ok) throw new Error("Unexpected failure");
		const policy = (result.stages[0] as ChainStage).completionPolicy;
		if (policy?.kind !== "state") throw new Error("Expected state policy");
		expect(await policy.evaluate("/consumer")).toEqual({ status: "pending" });
		expect(await policy.evaluate("/consumer")).toEqual({ status: "complete" });
		expect(check).toHaveBeenCalledWith("/consumer");
		expect(normalizeChain(config([{ ...stage, completionPolicy: { kind: "once" } }]))).toMatchObject({ ok: false, errors: expect.arrayContaining([expect.objectContaining({ code: "completion" })]) });
	});
	test("keeps raw override separate from built instruction and persists occurrence id", () => {
		const input = { ...config([{ name: definition.id, stageId: "draft", prompt: "User request: example" }]), chainAdapter: { buildStagePrompt: () => "consumer instruction" } };
		const compiled = compileChainToGraph({ ...input, runId: "run" });
		expect(compiled.graph.steps[0]).toMatchObject({ id: "draft", backend: { options: { stage: { stageId: "draft", prompt: "User request: example", instruction: "consumer instruction" }, spawn: { prompt: "consumer instruction", model: "test/model" } } } });
	});
	test("reports terminal placement before graph writes and passes raw prompt to direct executor", async () => {
		const gate = vi.fn().mockResolvedValue({ success: true, iterations: 1, durationMs: 0 });
		const adapter = { terminalGates: { approval: gate }, buildStagePrompt: () => "built" };
		const terminal = { name: definition.id, terminalGate: "approval", prompt: "raw" };
		expect(normalizeChain({ ...config([terminal, { name: definition.id }]), chainAdapter: adapter })).toMatchObject({ ok: false, errors: [{ code: "terminal" }] });
		await runStage(terminal, { ...config([terminal]), chainAdapter: adapter }, { spawn: vi.fn(), dispose() {} });
		expect(gate).toHaveBeenCalledWith(expect.objectContaining({ prompt: "raw", stage: expect.objectContaining({ instruction: "built" }) }));
	});
	test("named declarations win by lookup and capture defaults off", () => {
		expect(selectChain("spec-writer-pro", [{ name: "spec-writer-pro", description: "Named", stages: [{ name: "other" }], episodes: true }])).toEqual({ steps: [{ name: "other" }], episodes: true });
		expect(selectChain("spec-writer-pro", []).episodes).toBe(false);
	});
});
