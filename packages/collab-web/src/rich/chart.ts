/** The chart the terminal would draw under a table; loaded when a reply first has one. */
import { buildChart, planChart } from "../../../coding-agent/src/auto-graph/chart-plan";
import { renderChartSvg } from "../../../coding-agent/src/auto-graph/chart-svg";
import { analyzeTable } from "../../../coding-agent/src/auto-graph/table-data";

/** @param cells the table's rows, header first. */
export function chartSvg(cells: readonly string[][]): string | undefined {
	const table = analyzeTable(cells[0]!, cells.slice(1));
	const plan = planChart(table);
	const spec = plan && buildChart(table, plan);
	return spec && renderChartSvg(spec);
}
