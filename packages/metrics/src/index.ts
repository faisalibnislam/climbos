// @climbos/metrics: the single metric layer. Every dashboard, forecast,
// experiment and the AI computes numbers through these functions, from daily
// Facts, so CAC, ROAS, contribution profit, repeat rate, LTV and conversion
// rate are defined exactly once.

export type { Fact, ComputeOptions, ComputeResult, Grain } from "./compute";
export { compute, series, compare, ltvWindow } from "./compute";
export type { MetricId, MetricUnit, MetricDefinition, BaseFact, BusinessModel } from "./definitions";
export { METRICS, METRIC_PACKS, BASE_FACTS } from "./definitions";
export type { DateRange } from "./dates";
export { addDays, addMonths, weekStart, isDate } from "./dates";
