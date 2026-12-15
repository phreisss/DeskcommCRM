/**
 * GET  /api/v1/imoveis — os imóveis da imobiliária ativa, com os filtros da
 *      lista (`?cidade=&finalidade=&preco_min_cents=&preco_max_cents=&quartos_min=&status=`).
 * POST /api/v1/imoveis — cadastra um imóvel (ticket M02).
 *
 * Módulo opcional `imobiliario` (ADR-0002): sem ele instalado, 404.
 *
 * O imóvel é um item de `catalog_products` + o detalhe em `imoveis_detalhes`.
 * Gravar é por `fn_imobiliario_salvar` (migration 9719): item e detalhe na
 * mesma transação, e a permissão do ATOR conferida no banco — manager/admin,
 * ou o corretor com "corretor pode cadastrar imóveis" ligado. Ator e
 * organização vêm da sessão, nunca do corpo.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { imovelSchema, mensagensDoCadastro } from "@/lib/imoveis/cadastro";
import { filtrarImoveis, lerFiltros } from "@/lib/imoveis/filtros";
import { portaDoImovel } from "@/lib/imoveis/portao";
import { lerImoveis, respostaDoErroDoBanco, separarCadastro } from "@/lib/imoveis/servidor";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const porta = await portaDoImovel("viewer", requestId);
  if (!porta.ok) return porta.response;

  const lidos = await lerImoveis(await createClient(), porta.orgId);
  if (!lidos.ok) return fail("internal_error", "Erro ao listar os imóveis.", 500, { requestId });

  return ok(filtrarImoveis(lidos.imoveis, lerFiltros(req.nextUrl.searchParams)), { requestId });
}

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const porta = await portaDoImovel("agent", requestId);
  if (!porta.ok) return porta.response;

  const lido = imovelSchema.safeParse(await req.json().catch(() => null));
  if (!lido.success) {
    return fail("validation_failed", porta.t("Confira os campos do imóvel."), 422, {
      requestId,
      details: mensagensDoCadastro(lido.error),
    });
  }

  const { item, detalhe } = separarCadastro(lido.data);
  const { data, error } = await createAdminClient().rpc("fn_imobiliario_salvar", {
    p_ator: porta.userId,
    p_org: porta.orgId,
    p_id: null,
    p_item: item,
    p_detalhe: detalhe,
  });
  if (error) return respostaDoErroDoBanco(error, requestId, porta.t);
  const id = data as string;

  await audit({
    organizationId: porta.orgId,
    actorUserId: porta.userId,
    action: "imovel.created",
    resourceType: "catalog_products",
    resourceId: id,
    requestId,
  });

  return ok({ id }, { requestId, status: 201 });
}
