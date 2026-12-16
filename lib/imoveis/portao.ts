import "server-only";

/**
 * A PORTA DAS ROTAS DE IMÓVEIS (M02): papel mínimo da sessão e o módulo
 * `imobiliario` instalado. Sem o módulo a rota não existe (404), como a tela.
 *
 * O papel mínimo de quem GRAVA é `agent`: o corretor com a permissão ligada
 * cadastra. Quem decide se ele pode é o banco (`fn_imobiliario_pode_cadastrar`),
 * dentro da função que grava — aqui só se barra quem nunca poderia (viewer).
 */
import { fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import type { Role } from "@/lib/auth/types";
import { traduzir } from "@/lib/i18n/dicionario";
import { IDIOMA_PADRAO } from "@/lib/i18n/idiomas";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type PortaDoImovel =
  | { ok: true; userId: string; orgId: string; t: (texto: string) => string }
  | { ok: false; response: Response };

export async function portaDoImovel(minimo: Role, requestId: string): Promise<PortaDoImovel> {
  const authz = await requireRole(minimo, { requestId, resource: "imoveis_detalhes" });
  if (!authz.ok) return { ok: false, response: authz.response };
  if (!(await moduloLigado(createAdminClient(), "imobiliario"))) {
    return { ok: false, response: fail("not_found", "Not found.", 404, { requestId }) };
  }
  const idioma = authz.user.idioma ?? IDIOMA_PADRAO;
  return {
    ok: true,
    userId: authz.user.id,
    orgId: authz.org.orgId,
    t: (texto: string) => traduzir(texto, idioma),
  };
}
