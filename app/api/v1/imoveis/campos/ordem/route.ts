/**
 * PUT /api/v1/imoveis/campos/ordem — `{ ids }`: a ordem nova dos campos
 * personalizados (M03). A posição de cada campo é o lugar dele na lista.
 *
 * Só `manager`+. Grava por `fn_imobiliario_ordenar_campos` (migration 9723),
 * que é SECURITY INVOKER: chamada pela sessão, a RLS de `imoveis_campos`
 * decide — id de outra organização simplesmente não muda.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { TETO_DE_CAMPOS } from "@/lib/imoveis/campos";
import { portaDoImovel } from "@/lib/imoveis/portao";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const corpoSchema = z.object({ ids: z.array(z.uuid()).min(1).max(TETO_DE_CAMPOS) });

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

  const { data, error } = await (await createClient()).rpc("fn_imobiliario_ordenar_campos", {
    p_org: porta.orgId,
    p_ids: lido.data.ids,
  });
  if (error) return fail("internal_error", "Erro ao salvar a ordem.", 500, { requestId });

  await audit({
    organizationId: porta.orgId,
    actorUserId: porta.userId,
    action: "imovel.campos_reordered",
    resourceType: "imoveis_campos",
    resourceId: porta.orgId,
    metadata: { campos: lido.data.ids.length },
    requestId,
  });

  return ok({ atualizados: Number(data ?? 0) }, { requestId });
}
