/**
 * GET /api/v1/imoveis/:id — um imóvel da imobiliária ativa.
 * PUT /api/v1/imoveis/:id — edita (o corpo inteiro do cadastro, como no POST).
 *
 * Editar é pela mesma `fn_imobiliario_salvar` do cadastro: ela só alcança item
 * que JÁ é imóvel desta organização (senão P0002 → 404) e confere a permissão
 * do ator no banco. Ver `app/api/v1/imoveis/route.ts`.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { imovelSchema, mensagensDoCadastro } from "@/lib/imoveis/cadastro";
import { portaDoImovel, UUID } from "@/lib/imoveis/portao";
import { lerImoveis, respostaDoErroDoBanco, separarCadastro } from "@/lib/imoveis/servidor";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

type Contexto = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Contexto): Promise<Response> {
  const requestId = randomUUID();
  const porta = await portaDoImovel("viewer", requestId);
  if (!porta.ok) return porta.response;
  const { id } = await params;
  if (!UUID.test(id))
    return fail("not_found", porta.t("Imóvel não encontrado."), 404, { requestId });

  const lidos = await lerImoveis(await createClient(), porta.orgId, id);
  if (!lidos.ok) return fail("internal_error", "Erro ao ler o imóvel.", 500, { requestId });
  const imovel = lidos.imoveis[0];
  if (!imovel) return fail("not_found", porta.t("Imóvel não encontrado."), 404, { requestId });
  return ok(imovel, { requestId });
}

export async function PUT(req: NextRequest, { params }: Contexto): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const porta = await portaDoImovel("agent", requestId);
  if (!porta.ok) return porta.response;
  const { id } = await params;
  if (!UUID.test(id))
    return fail("not_found", porta.t("Imóvel não encontrado."), 404, { requestId });

  const lido = imovelSchema.safeParse(await req.json().catch(() => null));
  if (!lido.success) {
    return fail("validation_failed", porta.t("Confira os campos do imóvel."), 422, {
      requestId,
      details: mensagensDoCadastro(lido.error),
    });
  }

  const { item, detalhe } = separarCadastro(lido.data);
  const { error } = await createAdminClient().rpc("fn_imobiliario_salvar", {
    p_ator: porta.userId,
    p_org: porta.orgId,
    p_id: id,
    p_item: item,
    p_detalhe: detalhe,
  });
  if (error) return respostaDoErroDoBanco(error, requestId, porta.t);

  await audit({
    organizationId: porta.orgId,
    actorUserId: porta.userId,
    action: "imovel.updated",
    resourceType: "catalog_products",
    resourceId: id,
    requestId,
  });

  return ok({ id }, { requestId });
}
