/**
 * PUT    /api/v1/imoveis/campos/:id — muda nome, opções e "usar na busca" (M03).
 * DELETE /api/v1/imoveis/campos/:id — apaga o campo e, com ele, o valor dele
 *        em todos os imóveis (FK em cascata de `imoveis_valores`).
 *
 * Só `manager`+, pela SESSÃO (a RLS de `imoveis_campos` cobra o mesmo). O tipo
 * NÃO muda: a rota valida o corpo com o tipo gravado e não o envia ao banco —
 * e o gatilho `fn_imobiliario_conferir_campo` recusaria de qualquer jeito.
 * Campos-base não estão nesta tabela: não há rota para apagá-los.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { campoSchema, mensagensDoCampo, type CampoPersonalizado } from "@/lib/imoveis/campos";
import { portaDoImovel, UUID } from "@/lib/imoveis/portao";
import {
  COLUNAS_DO_CAMPO,
  contarValores,
  respostaDoErroDoCampo,
  traduzirDetalhes,
} from "@/lib/imoveis/servidor";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

type Contexto = { params: Promise<{ id: string }> };

/** O campo desta organização, ou nada — campo da outra não existe para esta porta. */
async function campoDaOrganizacao(
  supabase: Awaited<ReturnType<typeof createClient>>,
  orgId: string,
  id: string,
): Promise<CampoPersonalizado | null> {
  if (!UUID.test(id)) return null;
  const { data } = await supabase
    .from("imoveis_campos")
    .select(COLUNAS_DO_CAMPO)
    .eq("organization_id", orgId)
    .eq("id", id)
    .maybeSingle();
  return (data as CampoPersonalizado | null) ?? null;
}

export async function PUT(req: NextRequest, { params }: Contexto): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const porta = await portaDoImovel("manager", requestId);
  if (!porta.ok) return porta.response;
  const { id } = await params;

  const supabase = await createClient();
  const atual = await campoDaOrganizacao(supabase, porta.orgId, id);
  if (!atual) return fail("not_found", porta.t("Campo não encontrado."), 404, { requestId });

  const corpo = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const lido = campoSchema.safeParse({ ...(corpo ?? {}), tipo: atual.tipo });
  if (!lido.success) {
    return fail("validation_failed", porta.t("Confira o campo."), 422, {
      requestId,
      details: traduzirDetalhes(mensagensDoCampo(lido.error), porta.t),
    });
  }

  const { data, error } = await supabase
    .from("imoveis_campos")
    .update({
      nome: lido.data.nome,
      opcoes: "opcoes" in lido.data ? lido.data.opcoes : null,
      usar_na_busca: lido.data.usar_na_busca,
      updated_at: new Date().toISOString(),
    })
    .eq("organization_id", porta.orgId)
    .eq("id", id)
    .select(COLUNAS_DO_CAMPO)
    .single();
  if (error || !data) return respostaDoErroDoCampo(error, requestId, porta.t);

  await audit({
    organizationId: porta.orgId,
    actorUserId: porta.userId,
    action: "imovel.campo_updated",
    resourceType: "imoveis_campos",
    resourceId: id,
    metadata: { nome: lido.data.nome },
    requestId,
  });

  return ok(data, { requestId });
}

export async function DELETE(_req: NextRequest, { params }: Contexto): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const porta = await portaDoImovel("manager", requestId);
  if (!porta.ok) return porta.response;
  const { id } = await params;

  const supabase = await createClient();
  const atual = await campoDaOrganizacao(supabase, porta.orgId, id);
  if (!atual) return fail("not_found", porta.t("Campo não encontrado."), 404, { requestId });

  // Contado ANTES: depois do delete a cascata já levou os valores.
  const { count: valoresApagados } = await contarValores(supabase, porta.orgId, id);

  const { data, error } = await supabase
    .from("imoveis_campos")
    .delete()
    .eq("organization_id", porta.orgId)
    .eq("id", id)
    .select("id");
  if (error) return respostaDoErroDoCampo(error, requestId, porta.t);
  if (!data || (data as unknown[]).length === 0) {
    return fail("not_found", porta.t("Campo não encontrado."), 404, { requestId });
  }

  await audit({
    organizationId: porta.orgId,
    actorUserId: porta.userId,
    action: "imovel.campo_deleted",
    resourceType: "imoveis_campos",
    resourceId: id,
    metadata: { nome: atual.nome, valores_apagados: valoresApagados },
    requestId,
  });

  return ok({ id, valores_apagados: valoresApagados }, { requestId });
}
