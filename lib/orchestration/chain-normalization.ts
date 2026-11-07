import { isParallelGroupStep, resolveStagePrompt } from "./chain-steps.ts";
import { resolveSpawnAgent } from "./spawn-resolution.ts";
import { resolvePlanSlug } from "./stage-prompts.ts";
import type {
	ChainConfig, ChainNormalizationError, ChainStage, ChainStageContext,
	ChainStep, NormalizedChainStage,
} from "./types.ts";

export type ChainNormalizationResult =
	| { ok: true; stages: ChainStep[] }
	| { ok: false; errors: ChainNormalizationError[] };

/** Bind all occurrences once before invoking consumer classification. */
export function normalizeChain(config: ChainConfig): ChainNormalizationResult {
	const errors: ChainNormalizationError[] = [];
	const ids = new Set<string>();
	const bind = (stage: ChainStage, index: number, member: number): ChainStage => {
		const stageId = stage.stageId ?? `stage-${index + 1}-${member + 1}`;
		if (!/^[a-z0-9][a-z0-9-]*(?:\/[a-z0-9][a-z0-9-]*)?$/.test(stageId) || ids.has(stageId)) {
			errors.push({ code: "stage-id", stageId, message: `Invalid or duplicate stage id "${stageId}".` });
		}
		ids.add(stageId);
		try {
			const resolved = resolveSpawnAgent(config.registry, {
				role: stage.name, domainContext: config.domainContext,
				agentReference: stage.agentReference,
			});
			if (!resolved) throw new Error(`Unknown declaration "${stage.name}".`);
			// Visibility is checked separately from binding-aware execution resolution.
			const visibility = config.registry.resolveReferenceResult(stage.name, config.domainContext, config.requesterDomain ?? config.domainContext);
			if (visibility.kind === "internal") throw new Error(`Declaration "${stage.name}" is internal.`);
			return { ...stage, stageId, agentReference: resolved.reference, declarationId: resolved.qualifiedId, loop: stage.loop ?? resolved.definition.loop ?? false };
		} catch (error) {
			errors.push({ code: "declaration", stageId, message: error instanceof Error ? error.message : String(error) });
			return { ...stage, stageId };
		}
	};
	const steps = config.steps.map((step, index): ChainStep => isParallelGroupStep(step)
		? { ...step, stages: step.stages.map((stage, member) => bind(stage, index, member)) as [ChainStage, ...ChainStage[]] }
		: bind(step, index, 0));
	if (errors.length) return { ok: false, errors };
	const expectedPlanSlug = resolvePlanSlug(config);
	const normalize = (input: ChainStage, topologyIndex: number, parallel: boolean): ChainStage => {
		const definition = config.registry.get(input.agentReference?.resolved.qualifiedId ?? input.name, config.domainContext);
		if (!definition) throw new Error("Bound declaration disappeared during normalization.");
		const context: ChainStageContext = { stage: input, steps, topologyIndex, definition, registry: config.registry, completionLabel: config.completionLabel, models: config.models, thinking: config.thinking };
		const classified = config.chainAdapter?.classifyStage?.(context) ?? {};
		const stage = { ...classified, ...input };
		if (input.completionCheck && !input.completionPolicy) stage.completionPolicy = undefined;
		const fail = (code: ChainNormalizationError["code"], message: string) => errors.push({ code, stageId: stage.stageId, message });
		if (stage.completionCheck && stage.completionPolicy) fail("completion", "completionCheck and completionPolicy conflict.");
		const completionPolicy = stage.completionPolicy ?? (stage.completionCheck
			? { kind: "state" as const, evaluate: async (root: string) => ({ status: await stage.completionCheck?.(root) ? "complete" as const : "pending" as const }) }
			: { kind: "once" as const });
		if (stage.loop && completionPolicy.kind !== "state") fail("completion", "A loop stage requires an explicit state completion policy.");
		if (parallel && stage.loop) fail("parallel-loop", "Loop stages must run sequentially.");
		if (stage.terminalGate && (parallel || stage.loop || topologyIndex !== steps.length - 1)) fail("terminal", "Terminal gate must be a terminal sequential non-loop stage.");
		if (stage.terminalGate && !config.chainAdapter?.terminalGates?.[stage.terminalGate]) fail("terminal", `Unknown terminal gate "${stage.terminalGate}".`);
		const purpose = stage.purpose ?? { kind: "default" as const };
		const targets = purpose.kind === "default" ? [] : purpose.targetStageIds;
		for (const id of [...targets, ...(stage.reviewTarget?.producerStageIds ?? [])]) if (!ids.has(id)) fail("target", `Unknown target stage "${id}".`);
		const identity = stage.agentReference?.resolved.qualifiedId ?? stage.name;
		const model = stage.model ?? config.models?.[identity] ?? config.models?.[stage.name] ?? definition.model ?? config.models?.default ?? config.defaultModel ?? config.chainAdapter?.defaultModel;
		if (!model) fail("model", `No model supplied for "${identity}".`);
		const normalized = { ...stage, purpose, completionPolicy, expectedPlanSlug: stage.expectedPlanSlug ?? expectedPlanSlug,
			requiresPlanReviewTarget: stage.requiresPlanReviewTarget ?? false, model,
			thinkingLevel: stage.thinkingLevel ?? config.thinking?.[identity] ?? config.thinking?.[stage.name] ?? definition.thinkingLevel ?? config.thinking?.default ?? config.chainAdapter?.defaultThinkingLevel };
		return { ...normalized, completionCheck: undefined, instruction: stage.instruction ?? config.chainAdapter?.buildStagePrompt?.({ ...context, stage: normalized }) ?? resolveStagePrompt(stage.prompt, "Execute your assigned role.") };
	};
	const normalized = steps.map((step, index): ChainStep => isParallelGroupStep(step)
		? { ...step, stages: step.stages.map(stage => normalize(stage, index, true)) as [ChainStage, ...ChainStage[]] }
		: normalize(step, index, false));
	return errors.length ? { ok: false, errors } : { ok: true, stages: normalized };
}

export function assertNormalizedStage(stage: ChainStage): asserts stage is NormalizedChainStage {
	if (!stage.stageId || !stage.declarationId || !stage.purpose || !stage.completionPolicy || stage.instruction === undefined || !stage.model) throw new Error("Stage must be normalized before execution.");
}
