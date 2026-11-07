import { unqualifyRole } from "../../lib/agents/qualified-role.ts";
import { isParallelGroupStep } from "../../lib/orchestration/chain-steps.ts";
import { launchQualityReview, qualityReviewPlacement, qualityReviewPlanSlug } from "../../lib/orchestration/quality-review-launch.ts";
import type { ChainAdapter, ChainStageContext, ChainStep } from "../../lib/orchestration/types.ts";
import { evaluateDefaultCompletionState } from "./chain-completion.ts";
import { buildStagePrompt, deriveStagePromptPurpose, requiresPlanReviewTarget } from "./chain-prompts.ts";

const configKeys: Readonly<Record<string, string>> = {
	planner: "planner", "task-manager": "taskManager", coordinator: "coordinator",
	worker: "worker", "quality-manager": "qualityManager", "integration-verifier": "integrationVerifier", reviewer: "reviewer", fixer: "fixer",
};
export function roleToConfigKey(role: string): string | undefined { return configKeys[unqualifyRole(role)]; }
const leaves = (steps: readonly ChainStep[]) => steps.flatMap(step => isParallelGroupStep(step) ? step.stages : [step]);
const legacyPurpose = (context: ChainStageContext) => deriveStagePromptPurpose(context.steps, context.topologyIndex, context.stage);

/** Current coding content translates its conventions into the library protocol. */
export const codingChainAdapter: ChainAdapter = {
	defaultModel: "anthropic/claude-opus-4-7",
	classifyStage(context) {
		const legacy = legacyPurpose(context);
		const author = legacy.kind === "default" ? undefined : legacy.authorIdentity;
		const targetStageIds = leaves(context.steps).filter(stage => (stage.agentReference?.resolved.qualifiedId ?? stage.name) === author).flatMap(stage => stage.stageId ? [stage.stageId] : []);
		const purpose = legacy.kind === "plan-review" ? { kind: "plan-review" as const, targetStageIds }
			: legacy.kind === "revision" && legacy.reviewKind === "plan" ? { kind: "plan-revision" as const, targetStageIds } : { kind: "default" as const };
		const key = roleToConfigKey(context.stage.agentReference?.resolved.qualifiedId ?? context.stage.name);
		return {
			purpose, requiresPlanReviewTarget: requiresPlanReviewTarget(context.steps, context.topologyIndex, context.stage),
			...(context.stage.loop ? { completionPolicy: { kind: "state" as const, evaluate: (root: string) => evaluateDefaultCompletionState(root, context.completionLabel) } } : {}),
			...(key && context.models?.[key] ? { model: context.models[key] } : {}),
			...(key && context.thinking?.[key] ? { thinkingLevel: context.thinking[key] } : {}),
			...(qualityReviewPlacement({ steps: [context.stage], registry: context.registry }) !== "absent" ? { terminalGate: "quality-review" } : {}),
		};
	},
	buildStagePrompt(context) { return buildStagePrompt(context.stage, { completionLabel: context.completionLabel, purpose: legacyPurpose(context) }); },
	terminalGates: {
		"quality-review": async context => {
			const review = await launchQualityReview({ projectRoot: context.projectRoot, operatorNote: context.prompt, signal: context.signal, planSlug: context.planSlug, refusalReason: context.refusalReason });
			return { success: review.stepResult.outcome === "success", iterations: context.refusalReason ? 0 : 1, durationMs: 0, summary: review.stepResult.summary, run: review.ref, artifacts: review.stepResult.artifacts, ...(review.stepResult.outcome === "success" ? {} : { error: review.stepResult.summary }) };
		},
	},
	async refuse(config, errors) {
		if (!errors.some(error => error.code === "terminal")) return undefined;
		const refusal = await launchQualityReview({ ...config.qualityReview, projectRoot: config.projectRoot, planSlug: qualityReviewPlanSlug(config), refusalReason: "Quality Manager must be a terminal sequential stage." });
		return { success: false, stageResults: [], totalDurationMs: 0, errors: [refusal.stepResult.summary], run: refusal.ref };
	},
};
