/**
 * PUT /api/v1/imoveis/configuracao — `{ corretor_cadastra }`: libera ou não o
 * corretor (`agent`) para cadastrar e editar imóveis (ticket M02, permissão que
 * veio do original 02).
 *
 * Só o gestor muda (`manager`+). Grava pela SESSÃO: a RLS de
 * `imobiliario_configuracoes` exige o mesmo degrau — a rota cobra antes por
 * clareza da mensagem, não como segunda régua.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { portaDoImovel } from "@/lib/imoveis/portao";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const corpoSchema = z.object({ corretor_cadastra: z.boolean() });

export async function PUT(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const porta = await portaDoImovel("manager", requestId);
  if (!porta.ok) return porta.response;

  const lido = corpoSchema.safeParse(await req.json().catch(() => null));
  if (!lido.success) {
    return fail("validation_failed", porta.t("Dados inválidos."), 422, { requestId });
  }

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("imobiliario_configuracoes")
    .upsert(
      {
        organization_id: porta.orgId,
        corretor_cadastra: lido.data.corretor_cadastra,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "organization_id" },
    )
    .select("corretor_cadastra")
    .single();
  if (error || !data)
    return fail("internal_error", "Erro ao salvar a configuração.", 500, { requestId });

  await audit({
    organizationId: porta.orgId,
    actorUserId: porta.userId,
    action: "imobiliario.configuracao_updated",
    resourceType: "imobiliario_configuracoes",
    resourceId: porta.orgId,
    metadata: { corretor_cadastra: lido.data.corretor_cadastra },
    requestId,
  });

  return ok(data, { requestId });
}
