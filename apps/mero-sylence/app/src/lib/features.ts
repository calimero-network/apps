/** Which plan has a feature: the free plan (models on your computer), Cloud AI, or both. */
export type Plan = "free" | "cloud" | "both";

/**
 * The features both the pricing comparison and the tutorial name, and the plan that has each.
 * One list, so the two can't disagree.
 */
export const FEATURES = {
  record: { name: "Meet, Zoom and Teams in the browser", plan: "both" },
  upload: { name: "Upload a recording", plan: "both" },
  playback: { name: "Playback with the line highlighted", plan: "both" },
  summary: { name: "Summary and key points", plan: "both" },
  actionItems: { name: "Action items", plan: "both" },
  people: { name: "People insights", plan: "both" },
  workspace: { name: "Sealed workspace for your team", plan: "both" },
  search: { name: "Search every transcript", plan: "both" },
  share: { name: "Share excerpts by link", plan: "both" },
  collections: { name: "Collections", plan: "cloud" },
  interviewReview: { name: "Interview reviews of a collection", plan: "cloud" },
} as const satisfies Record<string, { name: string; plan: Plan }>;

export type FeatureId = keyof typeof FEATURES;

/**
 * What a plan's pill says. Cloud AI only features aren't locked; local models just can't do
 * them well. They say they use calls, or that Cloud AI is coming.
 */
export function planLabel(plan: Plan, cloudReady: boolean): string {
  if (plan === "free") return "Free";
  if (plan === "both") return "Free · Cloud AI";
  return `Cloud AI only · ${cloudReady ? "uses calls" : "Coming soon"}`;
}

/** Whether the free plan has `plan`'s features. */
export const onFree = (plan: Plan): boolean => plan !== "cloud";
/** Whether Cloud AI has `plan`'s features. */
export const onCloud = (plan: Plan): boolean => plan !== "free";
