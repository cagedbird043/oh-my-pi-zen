import type { ToolResultMessage } from "@oh-my-pi/pi-ai";
import type { AgentToolCall } from "./types";

export function createUnknownToolOutcomeResultMessage(toolCall: AgentToolCall): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId: toolCall.id,
		toolName: toolCall.name,
		content: [
			{
				type: "text",
				text: "The tool's execution outcome is unknown: the provider stream ended before a result arrived. Verify what happened before reissuing this call.",
			},
		],
		isError: true,
		timestamp: Date.now(),
	};
}
