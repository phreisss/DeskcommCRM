/**
 * PATCH /api/v1/imoveis/:id/status — `{ status }`: muda a situação do imóvel.
 *
 * Por `fn_imobiliario_mudar_status` (migration 9719), que troca o status e o
 * `ativo` do item na mesma transação: só `disponivel` aparece na busca do
 * agente (`crm_search_products` filtra `ativo`). Decisão do dono do produto,
 * 14/12/2026.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { STATUS_DO_IMOVEL } from "@/lib/imoveis/cadastro";
import { portaDoImovel, UUID } from "@/lib/imoveis/portao";
import { respostaDoErroDoBanco } from "@/lib/imoveis/servidor";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const corpoSchema = z.object({ status: z.enum(STATUS_DO_IMOVEL) });

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const porta = await portaDoImovel("agent", requestId);
  if (!porta.ok) return porta.response;
  const { id } = await params;
  if (!UUID.test(id))
    return fail("not_found", porta.t("Imóvel não encontrado."), 404, { requestId });

  const lido = corpoSchema.safeParse(await req.json().catch(() => null));
  if (!lido.success) {
    return fail("validation_failed", porta.t("Escolha a situação do imóvel."), 422, { requestId });
  }

  const { error } = await createAdminClient().rpc("fn_imobiliario_mudar_status", {
    p_ator: porta.userId,
    p_org: porta.orgId,
    p_id: id,
    p_status: lido.data.status,
  });
  if (error) return respostaDoErroDoBanco(error, requestId, porta.t);

  await audit({
    organizationId: porta.orgId,
    actorUserId: porta.userId,
    action: "imovel.status_changed",
    resourceType: "catalog_products",
    resourceId: id,
    metadata: { status: lido.data.status },
    requestId,
  });

  return ok({ id, status: lido.data.status }, { requestId });
}
