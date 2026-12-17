import { Box, Text } from "ink";
import { useAnimationTick } from "../components.js";
import { theme } from "../theme.js";
import type { SubAgentStatus } from "../../subagent-status.js";

export interface AgentTab {
  id: string;
  label: string;
  status?: AgentTabStatus;
}

export type AgentTabStatus = SubAgentStatus;

export const AGENT_STATUS_DOT = "◈";

export function agentStatusColor(status: AgentTabStatus, blinkOn = true): string {
  if (status === "working") return blinkOn ? theme.running : theme.faint;
  if (status === "ended") return theme.ok;
  if (status === "error") return theme.error;
  return theme.faint;
}

const AGENT_BLINK_MS = 500;

const TICK_MS = 80;

function useBlink(active: boolean, intervalMs = AGENT_BLINK_MS): boolean {
  const tick = useAnimationTick();
  if (!active) return true;
  return Math.floor(tick / Math.max(1, Math.round(intervalMs / TICK_MS))) % 2 === 0;
}

export function agentTabStyle(active: boolean): {
  color: string;
  bold: boolean;
  backgroundColor?: string;
} {
  return {
    color: active ? theme.assistant : theme.dim,
    bold: active,
    backgroundColor: active ? theme.border : undefined,
  };
}

export interface AgentTabsProps {
  tabs: readonly AgentTab[];
  activeId: string;
  /** 浮层开着时压暗（ink 没有 alpha，压暗是 scrim 的等价物） */
  dim?: boolean;
}

export function AgentTabs({ tabs, activeId, dim }: AgentTabsProps) {
  const blinkOn = useBlink(tabs.some((tab) => tab.status === "working"));

  return (
    <Box>
      <Text wrap="truncate" dimColor={dim}>
        {tabs.map((tab) => {
          const active = tab.id === activeId;
          return (
            <Text key={tab.id} {...agentTabStyle(active)} dimColor={dim}>
              {" "}
              {tab.status ? (
                <Text color={agentStatusColor(tab.status, blinkOn)} dimColor={dim}>
                  {AGENT_STATUS_DOT}
                </Text>
              ) : null}
              {tab.label}{" "}
            </Text>
          );
        })}
      </Text>
    </Box>
  );
}
