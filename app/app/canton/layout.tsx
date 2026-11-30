import { notFound } from "next/navigation";
import { CANTON_ENABLED } from "../../lib/canton-enabled";
import type { ReactNode } from "react";
import { CantonWorkspace } from "../../components/canton/workspace";
import "./canton.css";

export default function CantonLayout({ children }: { children: ReactNode }) {
  if (!CANTON_ENABLED) notFound();
  return <CantonWorkspace>{children}</CantonWorkspace>;
}
