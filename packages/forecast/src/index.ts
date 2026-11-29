// @climbos/forecast: TypeScript forecasting used when the Python worker
// (StatsForecast, Chronos) isn't available, plus the deterministic scenario
// planner. Small businesses have thin data, so every forecast carries ranges
// and its own backtest error.

export type { Point } from "./prepare";
export { prepareHistory } from "./prepare";
export type { Forecast, ForecastPoint, ForecastOptions } from "./forecast";
export { forecast, MIN_POINTS } from "./forecast";
export type { MethodName } from "./models";
export type { ScenarioBase, ScenarioChanges, ScenarioOutcome } from "./scenario";
export { scenario } from "./scenario";
