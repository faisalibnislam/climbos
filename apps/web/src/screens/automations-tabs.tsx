"use client";
// The strip that Automations, Recipes and Standing instructions share. They are three addresses, so Back and links work.
import { Tabs } from "@/ui/kit";

const TABS = [{ id: "automations", title: "Automations", href: "/app/automations" }, { id: "recipes", title: "Recipes", href: "/app/automations/recipes" }, { id: "standing", title: "Standing instructions", href: "/app/assistant" }] as const;
export const AutomationsTabs = ({ at }: { at: (typeof TABS)[number]["id"] }) => <Tabs tabs={TABS} value={at} />;
