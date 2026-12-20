import type { AppStrings } from "./get-app-strings";
import type { ReportSender } from "./reports";

type Translate = (key: keyof AppStrings) => string;

/** An admin's role in the viewer's language. */
export function roleText(role: string, t: Translate): string {
  if (role === "tenant_rep") return t("role_tenant_rep");
  if (role === "system_admin") return t("role_system_admin");
  if (role === "mgmt_rep") return t("role_mgmt_rep");
  return t("role_admin");
}

/** A report's sender in words: "Unit 3B", or the role of the admin who sent it. Never a person. */
export function senderText(sender: ReportSender, t: Translate): string {
  if (!sender) return t("report_sender_gone");
  return "unit" in sender ? `${t("common_unit")} ${sender.unit}` : roleText(sender.role, t);
}

/** The kind of program that loaded a tracking image or followed a link (AgentClass), in words. */
export function agentText(agent: string, t: Translate): string {
  if (agent === "mail_proxy") return t("report_agent_mail_proxy");
  if (agent === "mail_app") return t("report_agent_mail_app");
  if (agent === "browser") return t("report_agent_browser");
  if (agent === "automated") return t("report_agent_automated");
  return t("report_agent_unknown");
}
