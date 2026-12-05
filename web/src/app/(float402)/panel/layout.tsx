import { PanelShell } from "../_components/shell";

export default function PanelLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <PanelShell>{children}</PanelShell>;
}
