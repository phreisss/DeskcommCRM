/**
 * POST /api/v1/imoveis/:id/fotos — sobe UMA foto (multipart `file`) e a põe no fim.
 * PUT  /api/v1/imoveis/:id/fotos — `{ fotos: string[] }`: reordena e remove. A
 *      primeira é a capa, na lista e no WhatsApp.
 *
 * As fotos são as do item do catálogo (`catalog_products.fotos`, bucket
 * `catalog-photos`) com as MESMAS regras da rota de produtos
 * (`app/api/v1/products/[id]/fotos/route.ts`, `lib/catalogo/fotos.ts`): bytes
 * farejados, caminho gerado aqui, PUT que só reordena e remove.
 *
 * ⚠️ Por que o service role, e não a sessão: a escrita em `catalog_products` é
 * de `manager` (RLS do núcleo), e o corretor liberado também envia fotos.
 * Então a rota (1) pergunta ao banco se o ATOR pode cadastrar
 * (`fn_imobiliario_pode_cadastrar`), (2) confere que o item é imóvel DESTA
 * organização e (3) filtra `organization_id` em toda leitura e escrita.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { lerCorpoComTeto } from "@/lib/api/corpo-com-teto";
import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import {
  BUCKET_DAS_FOTOS,
  conferirNovaOrdem,
  extensaoDe,
  farejarTipo,
  MAXIMO_DE_FOTOS,
  TAMANHO_MAXIMO_DA_FOTO,
} from "@/lib/catalogo/fotos";
import { apagarDoBucket } from "@/lib/catalogo/fotos-no-bucket";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { portaDoImovel, UUID, type PortaDoImovel } from "@/lib/imoveis/portao";
import { cadastroLiberado, ehImovelDaOrganizacao } from "@/lib/imoveis/servidor";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

type Contexto = { params: Promise<{ id: string }> };

const ordemSchema = z.object({ fotos: z.array(z.string().min(1).max(300)).max(MAXIMO_DE_FOTOS) });

/** Porta + permissão do ator + imóvel desta organização. */
async function autorizar(
  requestId: string,
  params: Contexto["params"],
): Promise<
  | { ok: true; porta: Extract<PortaDoImovel, { ok: true }>; id: string }
  | { ok: false; response: Response }
> {
  const porta = await portaDoImovel("agent", requestId);
  if (!porta.ok) return porta;
  const { id } = await params;
  if (!(await cadastroLiberado(porta.orgId, porta.userId))) {
    return {
      ok: false,
      response: fail(
        "forbidden_role",
        porta.t("Você não tem permissão para cadastrar imóveis."),
        403,
        { requestId },
      ),
    };
  }
  if (!UUID.test(id) || !(await ehImovelDaOrganizacao(porta.orgId, id))) {
    return {
      ok: false,
      response: fail("not_found", porta.t("Imóvel não encontrado."), 404, { requestId }),
    };
  }
  return { ok: true, porta, id };
}

async function fotosAtuais(orgId: string, id: string): Promise<string[] | null> {
  const { data } = await createAdminClient()
    .from("catalog_products")
    .select("fotos")
    .eq("organization_id", orgId)
    .eq("id", id)
    .maybeSingle();
  return data ? ((data as { fotos: string[] | null }).fotos ?? []) : null;
}

async function gravarFotos(orgId: string, id: string, fotos: string[]): Promise<boolean> {
  const { data, error } = await createAdminClient()
    .from("catalog_products")
    .update({ fotos })
    .eq("organization_id", orgId)
    .eq("id", id)
    .select("id")
    .maybeSingle();
  return !error && data !== null;
}

export async function POST(req: NextRequest, { params }: Contexto): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const autorizado = await autorizar(requestId, params);
  if (!autorizado.ok) return autorizado.response;
  const { porta, id } = autorizado;
  const { orgId, t } = porta;

  const atuais = await fotosAtuais(orgId, id);
  if (atuais === null) return fail("not_found", t("Imóvel não encontrado."), 404, { requestId });
  if (atuais.length >= MAXIMO_DE_FOTOS) {
    return fail("validation_failed", t("Cada imóvel tem no máximo 5 fotos."), 422, { requestId });
  }

  const corpo = await lerCorpoComTeto(req, TAMANHO_MAXIMO_DA_FOTO + 1_048_576, {
    requestId,
    acimaDoTeto: t("A foto precisa ter até 5 MB."),
  });
  if (!corpo.ok) return corpo.response;
  const form = await corpo.corpo.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) {
    return fail("validation_failed", t("Escolha uma foto para enviar."), 422, { requestId });
  }
  if (file.size > TAMANHO_MAXIMO_DA_FOTO) {
    return fail("payload_too_large", t("A foto precisa ter até 5 MB."), 413, { requestId });
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const tipo = farejarTipo(bytes);
  if (!tipo) {
    return fail("unsupported_media_type", t("A foto precisa ser JPG ou PNG."), 415, { requestId });
  }

  const caminho = `${orgId}/${id}/${randomUUID()}.${extensaoDe(tipo)}`;
  const { error: erroUp } = await createAdminClient()
    .storage.from(BUCKET_DAS_FOTOS)
    .upload(caminho, bytes, { contentType: tipo, upsert: false });
  if (erroUp) {
    logger.error("[imoveis/fotos] upload falhou", { detalhe: erroUp.message, requestId });
    return fail("internal_error", "Erro ao subir a foto.", 500, { requestId });
  }

  // Ler-e-gravar sem trava, como na rota de produtos: dois envios no mesmo
  // instante podem perder um caminho (arquivo órfão; o imóvel segue íntegro).
  const fotos = [...atuais, caminho];
  if (!(await gravarFotos(orgId, id, fotos))) {
    await apagarDoBucket(orgId, id, [caminho], requestId);
    return fail("internal_error", "Erro ao salvar a foto.", 500, { requestId });
  }

  await audit({
    organizationId: orgId,
    actorUserId: porta.userId,
    action: "imovel.photo_added",
    resourceType: "catalog_products",
    resourceId: id,
    requestId,
  });

  return ok({ fotos }, { requestId });
}

export async function PUT(req: NextRequest, { params }: Contexto): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const autorizado = await autorizar(requestId, params);
  if (!autorizado.ok) return autorizado.response;
  const { porta, id } = autorizado;
  const { orgId, t } = porta;

  const lido = ordemSchema.safeParse(await req.json().catch(() => null));
  if (!lido.success) return fail("validation_failed", t("Dados inválidos."), 422, { requestId });

  const atuais = await fotosAtuais(orgId, id);
  if (atuais === null) return fail("not_found", t("Imóvel não encontrado."), 404, { requestId });

  const conferida = conferirNovaOrdem(atuais, lido.data.fotos);
  if (!conferida.ok) {
    return fail("conflict", t("As fotos mudaram. Recarregue a página."), 409, { requestId });
  }

  if (!(await gravarFotos(orgId, id, lido.data.fotos))) {
    return fail("internal_error", "Erro ao salvar as fotos.", 500, { requestId });
  }
  await apagarDoBucket(orgId, id, conferida.removidas, requestId);

  await audit({
    organizationId: orgId,
    actorUserId: porta.userId,
    action: "imovel.photos_updated",
    resourceType: "catalog_products",
    resourceId: id,
    requestId,
  });

  return ok({ fotos: lido.data.fotos }, { requestId });
}
