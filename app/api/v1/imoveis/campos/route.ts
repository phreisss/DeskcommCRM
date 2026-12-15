/**
 * GET  /api/v1/imoveis/campos — os campos personalizados da imobiliária ativa,
 *      na ordem do gestor. Quem consulta imóvel lê (o formulário precisa deles).
 * POST /api/v1/imoveis/campos — cria um campo (ticket M03). Só `manager`+.
 *
 * Módulo opcional `imobiliario` (ADR-0002): sem ele instalado, 404.
 *
 * Grava pela SESSÃO: a RLS de `imoveis_campos` exige `manager` e a
 * organização do membro; o CHECK do banco recusa lista sem opção e texto na
 * busca. A rota cobra o mesmo antes, para a mensagem sair no campo certo.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { campoSchema, mensagensDoCampo, TETO_DE_CAMPOS } from "@/lib/imoveis/campos";
import { portaDoImovel } from "@/lib/imoveis/portao";
import {
  COLUNAS_DO_CAMPO,
  lerCampos,
  respostaDoErroDoCampo,
  traduzirDetalhes,
} from "@/lib/imoveis/servidor";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const porta = await portaDoImovel("viewer", requestId);
  if (!porta.ok) return porta.response;

  const lidos = await lerCampos(await createClient(), porta.orgId);
  if (!lidos.ok) return fail("internal_error", "Erro ao listar os campos.", 500, { requestId });
  return ok(lidos.campos, { requestId });
}

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const porta = await portaDoImovel("manager", requestId);
  if (!porta.ok) return porta.response;

  const lido = campoSchema.safeParse(await req.json().catch(() => null));
  if (!lido.success) {
    return fail("validation_failed", porta.t("Confira o campo."), 422, {
      requestId,
      details: traduzirDetalhes(mensagensDoCampo(lido.error), porta.t),
    });
  }

  const supabase = await createClient();
  const { count } = await supabase
    .from("imoveis_campos")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", porta.orgId);
  if ((count ?? 0) >= TETO_DE_CAMPOS) {
    return fail("validation_failed", porta.t("Cada imobiliária tem no máximo 50 campos."), 422, {
      requestId,
    });
  }

  const { data, error } = await supabase
    .from("imoveis_campos")
    .insert({
      organization_id: porta.orgId,
      nome: lido.data.nome,
      tipo: lido.data.tipo,
      opcoes: "opcoes" in lido.data ? lido.data.opcoes : null,
      usar_na_busca: lido.data.usar_na_busca,
    })
    .select(COLUNAS_DO_CAMPO)
    .single();
  if (error || !data) return respostaDoErroDoCampo(error, requestId, porta.t);
  const campo = data as unknown as { id: string };

  await audit({
    organizationId: porta.orgId,
    actorUserId: porta.userId,
    action: "imovel.campo_created",
    resourceType: "imoveis_campos",
    resourceId: campo.id,
    metadata: { nome: lido.data.nome, tipo: lido.data.tipo },
    requestId,
  });

  return ok(data, { requestId, status: 201 });
}
