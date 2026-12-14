/**
 * A porta de Imóveis (M01): só existe com o módulo `imobiliario` instalado.
 *
 * Sem o módulo, nem o gestor nem o corretor alcançam `/app/imoveis` — nem pelo
 * "Ver tudo em CRM" nem pela busca. Com o módulo, os dois alcançam: o corretor
 * consulta o imóvel para atender, e o gestor cadastra.
 */
import { describe, expect, it } from "vitest";

import type { ModuloOpcional } from "@/lib/instalacao/modulos";
import type { Role } from "@/lib/auth/types";
import { hubSections, searchable } from "@/lib/navigation/registry";

const hub = (role: Role, modulos: readonly ModuloOpcional[]) =>
  hubSections("crm", false, role, undefined, modulos).flatMap((s) => s.items.map((i) => i.href));
const busca = (role: Role, modulos: readonly ModuloOpcional[]) =>
  searchable(false, role, undefined, modulos).map((d) => d.href);

describe("a porta de Imóveis", () => {
  it.each(["manager", "agent"] as const)("sem o módulo, o %s não tem porta para Imóveis", (papel) => {
    expect(hub(papel, [])).not.toContain("/app/imoveis");
    expect(busca(papel, [])).not.toContain("/app/imoveis");
  });

  it.each(["manager", "agent"] as const)("com o módulo, o %s chega em Imóveis pelo CRM e pela busca", (papel) => {
    expect(hub(papel, ["imobiliario"])).toContain("/app/imoveis");
    expect(busca(papel, ["imobiliario"])).toContain("/app/imoveis");
  });
});
