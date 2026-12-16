import "server-only";

/**
 * O IMÓVEL NO SERVIDOR (ticket M02) — o que as rotas de `/api/v1/imoveis` e a
 * tela compartilham: ler o imóvel (item do catálogo + detalhe), perguntar ao
 * banco se a pessoa pode cadastrar, e traduzir a recusa do banco em resposta.
 *
 * ─── Quem decide a permissão é o banco ──────────────────────────────────────
 *
 * Gravar passa por `fn_imobiliario_salvar` / `fn_imobiliario_mudar_status`
 * (migration 9719), que conferem a permissão do ATOR e gravam item e detalhe na
 * mesma transação. A rota só resolve QUEM é o ator (sessão validada) e de QUAL
 * organização (org ativa, nunca do corpo), e chama a função com o service role.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { fail } from "@/lib/api/wrappers";
import { BUCKET_DAS_FOTOS, fotoPertenceAoProduto } from "@/lib/catalogo/fotos";
import type {
  Finalidade,
  ImovelDoCadastro,
  StatusDoImovel,
  TipoDeImovel,
} from "@/lib/imoveis/cadastro";
import { createAdminClient } from "@/lib/supabase/admin";

/** As colunas da leitura: o detalhe, com o item do catálogo embutido pela FK. */
export const COLUNAS_DO_IMOVEL =
  "product_id, finalidade, tipo, cidade, bairro, condominio_cents, quartos, suites, vagas, area_m2, link, status, updated_at, " +
  "catalog_products!inner(codigo, nome, descricao, preco_cents, moeda, fotos)";

/** Teto da lista: uma imobiliária cabe em memória, e os filtros são puros (`filtros.ts`). */
export const TETO_DA_LISTA = 1000;

export interface Imovel {
  id: string;
  codigo: string;
  nome: string;
  descricao: string | null;
  preco_cents: number;
  moeda: string;
  fotos: string[];
  finalidade: Finalidade;
  tipo: TipoDeImovel;
  cidade: string;
  bairro: string | null;
  condominio_cents: number | null;
  quartos: number | null;
  suites: number | null;
  vagas: number | null;
  area_m2: number | null;
  link: string | null;
  status: StatusDoImovel;
  updated_at: string;
}

interface LinhaDoBanco {
  product_id: string;
  finalidade: Finalidade;
  tipo: TipoDeImovel;
  cidade: string;
  bairro: string | null;
  condominio_cents: number | string | null;
  quartos: number | null;
  suites: number | null;
  vagas: number | null;
  area_m2: number | string | null;
  link: string | null;
  status: StatusDoImovel;
  updated_at: string;
  catalog_products: {
    codigo: string;
    nome: string;
    descricao: string | null;
    preco_cents: number | string;
    moeda: string;
    fotos: string[] | null;
  } | null;
}

const numeroOuNulo = (v: number | string | null) => (v === null ? null : Number(v));

/** Uma linha do banco (detalhe + item embutido) vira o imóvel da API e da tela. */
export function achatarImovel(linha: LinhaDoBanco): Imovel {
  const item = linha.catalog_products;
  return {
    id: linha.product_id,
    codigo: item?.codigo ?? "",
    nome: item?.nome ?? "",
    descricao: item?.descricao ?? null,
    preco_cents: Number(item?.preco_cents ?? 0),
    moeda: item?.moeda ?? "BRL",
    fotos: item?.fotos ?? [],
    finalidade: linha.finalidade,
    tipo: linha.tipo,
    cidade: linha.cidade,
    bairro: linha.bairro,
    condominio_cents: numeroOuNulo(linha.condominio_cents),
    quartos: linha.quartos,
    suites: linha.suites,
    vagas: linha.vagas,
    area_m2: numeroOuNulo(linha.area_m2),
    link: linha.link,
    status: linha.status,
    updated_at: linha.updated_at,
  };
}

/**
 * Os imóveis da organização (ou um só, com `id`). Lê com o cliente que a rota
 * passar — a sessão, recortada pela RLS — e filtra a organização mesmo assim:
 * a pessoa pode ser membro de duas imobiliárias.
 */
export async function lerImoveis(
  db: SupabaseClient,
  orgId: string,
  id?: string,
): Promise<{ ok: true; imoveis: Imovel[] } | { ok: false; codigo: string | undefined }> {
  let q = db.from("imoveis_detalhes").select(COLUNAS_DO_IMOVEL).eq("organization_id", orgId);
  if (id) q = q.eq("product_id", id);
  const { data, error } = await q.order("updated_at", { ascending: false }).limit(TETO_DA_LISTA);
  if (error) return { ok: false, codigo: (error as { code?: string }).code };
  return { ok: true, imoveis: ((data ?? []) as unknown as LinhaDoBanco[]).map(achatarImovel) };
}

/** A pergunta do banco, para o ATOR desta sessão — a mesma que as funções de gravação fazem. */
export async function cadastroLiberado(orgId: string, userId: string): Promise<boolean> {
  const { data, error } = await createAdminClient().rpc("fn_imobiliario_pode_cadastrar", {
    p_ator: userId,
    p_org: orgId,
  });
  return !error && data === true;
}

/**
 * O imóvel é DESTA organização? Para as rotas de foto, que escrevem com o
 * service role: o item precisa ter detalhe de imóvel aqui — a camiseta do
 * catálogo não é alcançada pela porta do imóvel.
 */
export async function ehImovelDaOrganizacao(orgId: string, id: string): Promise<boolean> {
  const { data } = await createAdminClient()
    .from("imoveis_detalhes")
    .select("product_id")
    .eq("organization_id", orgId)
    .eq("product_id", id)
    .maybeSingle();
  return data !== null;
}

/** O cadastro validado vira os dois `jsonb` que `fn_imobiliario_salvar` recebe. */
export function separarCadastro(dados: ImovelDoCadastro): {
  item: Record<string, unknown>;
  detalhe: Record<string, unknown>;
} {
  return {
    item: {
      codigo: dados.codigo ?? null,
      nome: dados.nome,
      descricao: dados.descricao ?? null,
      preco_cents: dados.preco_cents,
    },
    detalhe: {
      finalidade: dados.finalidade,
      tipo: dados.tipo,
      cidade: dados.cidade,
      bairro: dados.bairro ?? null,
      condominio_cents: dados.condominio_cents ?? null,
      quartos: dados.quartos ?? null,
      suites: dados.suites ?? null,
      vagas: dados.vagas ?? null,
      area_m2: dados.area_m2 ?? null,
      link: dados.link ?? null,
      status: dados.status,
    },
  };
}

/**
 * A recusa do banco vira a resposta que a tela sabe mostrar. O que não está
 * aqui é 500: um erro que ninguém previu não se disfarça de erro de digitação.
 */
export function respostaDoErroDoBanco(
  error: { code?: string; message?: string },
  requestId: string,
  t: (texto: string) => string,
): Response {
  const mensagem = error.message ?? "";
  if (error.code === "42501") {
    return fail("forbidden_role", t("Você não tem permissão para cadastrar imóveis."), 403, {
      requestId,
    });
  }
  if (error.code === "P0002" || error.code === "42P01" || error.code === "42883") {
    return fail("not_found", t("Imóvel não encontrado."), 404, { requestId });
  }
  if (error.code === "23505") {
    return fail("conflict", t("Já existe um imóvel ou produto com esse código."), 409, {
      requestId,
      details: { codigo: t("Já existe um imóvel ou produto com esse código.") },
    });
  }
  if (error.code === "23502" || error.code === "23514" || error.code === "22P02") {
    return fail("validation_failed", t("Confira os campos do imóvel."), 422, {
      requestId,
      details: { _: mensagem },
    });
  }
  return fail("internal_error", "Erro ao salvar o imóvel.", 500, { requestId });
}

/**
 * URLs assinadas (1 h) das fotos — só caminho que é DO imóvel, como na tela de
 * produtos: a assinatura é por service role, e a coluna é gravável pela sessão
 * de um gestor.
 */
export async function assinarFotos(
  orgId: string,
  imoveis: readonly Imovel[],
): Promise<Record<string, string>> {
  const caminhos = imoveis.flatMap((i) =>
    i.fotos.filter((c) => fotoPertenceAoProduto(c, orgId, i.id)),
  );
  const urls: Record<string, string> = {};
  if (caminhos.length === 0) return urls;
  const { data } = await createAdminClient()
    .storage.from(BUCKET_DAS_FOTOS)
    .createSignedUrls(caminhos, 3600);
  for (const a of data ?? []) {
    if (a.path && a.signedUrl) urls[a.path] = a.signedUrl;
  }
  return urls;
}
