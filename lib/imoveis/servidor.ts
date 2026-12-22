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
import {
  ehMensagemDosCampos,
  MENSAGENS_DOS_CAMPOS,
  TETO_DE_CAMPOS,
  type CampoPersonalizado,
  type ValorDeCampo,
} from "@/lib/imoveis/campos";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * As colunas da leitura: o detalhe, com o item do catálogo embutido pela FK e
 * os valores dos campos personalizados (M03) pela FK de `imoveis_valores`.
 */
export const COLUNAS_DO_IMOVEL =
  "product_id, finalidade, tipo, cidade, bairro, condominio_cents, quartos, suites, vagas, area_m2, link, status, updated_at, " +
  "catalog_products!inner(codigo, nome, descricao, preco_cents, moeda, fotos), " +
  "imoveis_valores(campo_id, valor_bool, valor_numero, valor_texto)";

/** As colunas de um campo personalizado (M03). */
export const COLUNAS_DO_CAMPO = "id, nome, tipo, opcoes, usar_na_busca, posicao";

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
  /** Valor de cada campo personalizado preenchido, pelo id do campo (M03). */
  campos: Record<string, ValorDeCampo>;
}

export interface ValorDoBanco {
  campo_id: string;
  valor_bool: boolean | null;
  valor_numero: number | string | null;
  valor_texto: string | null;
}

export interface LinhaDoBanco {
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
  imoveis_valores?: ValorDoBanco[] | null;
}

const numeroOuNulo = (v: number | string | null) => (v === null ? null : Number(v));

/** Cada linha de `imoveis_valores` guarda o valor numa coluna só — a do tipo do campo. */
function valoresDoBanco(linhas: readonly ValorDoBanco[] | null | undefined): Record<string, ValorDeCampo> {
  const saida: Record<string, ValorDeCampo> = {};
  for (const v of linhas ?? []) {
    if (v.valor_bool !== null) saida[v.campo_id] = v.valor_bool;
    else if (v.valor_numero !== null) saida[v.campo_id] = Number(v.valor_numero);
    else if (v.valor_texto !== null) saida[v.campo_id] = v.valor_texto;
  }
  return saida;
}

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
    campos: valoresDoBanco(linha.imoveis_valores),
  };
}

/** Os campos personalizados da organização, na ordem que o gestor definiu (M03). */
export async function lerCampos(
  db: SupabaseClient,
  orgId: string,
): Promise<{ ok: true; campos: CampoPersonalizado[] } | { ok: false; codigo: string | undefined }> {
  const { data, error } = await db
    .from("imoveis_campos")
    .select(COLUNAS_DO_CAMPO)
    .eq("organization_id", orgId)
    .order("posicao", { ascending: true })
    .limit(TETO_DE_CAMPOS);
  if (error) return { ok: false, codigo: (error as { code?: string }).code };
  return { ok: true, campos: (data ?? []) as CampoPersonalizado[] };
}

/** Em quantos imóveis cada campo está preenchido — o aviso de "apagar" diz quantos perdem o valor. */
export async function contarUsoDosCampos(
  db: SupabaseClient,
  orgId: string,
  campos: readonly CampoPersonalizado[],
): Promise<Record<string, number>> {
  // Uma contagem por campo (≤ 50), e não a leitura de todas as linhas: o
  // PostgREST corta a resposta no teto de linhas, e a contagem sairia menor.
  const contagens = await Promise.all(
    campos.map(async (c) => {
      const { count } = await contarValores(db, orgId, c.id);
      return [c.id, count] as const;
    }),
  );
  return Object.fromEntries(contagens);
}

/** Quantos imóveis têm valor neste campo. */
export async function contarValores(
  db: SupabaseClient,
  orgId: string,
  campoId: string,
): Promise<{ count: number }> {
  const { count } = await db
    .from("imoveis_valores")
    .select("campo_id", { count: "exact", head: true })
    .eq("organization_id", orgId)
    .eq("campo_id", campoId);
  return { count: count ?? 0 };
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
      // Sem a chave, a função do banco deixa os valores como estão (M03).
      ...(dados.campos === undefined ? {} : { campos: dados.campos }),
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
  // M03: os valores dos campos personalizados.
  if (error.code === "22023") {
    return fail(
      "validation_failed",
      t("Um campo personalizado deste imóvel foi apagado. Recarregue a página e salve de novo."),
      422,
      { requestId },
    );
  }
  if (error.code === "23514" && mensagem.includes("imovel_valor_fora_da_lista")) {
    return fail("validation_failed", t("Escolha uma das opções."), 422, {
      requestId,
      details: { _: t("Escolha uma das opções.") },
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

/**
 * As mensagens de validação no idioma de quem pediu. Só as do conjunto fechado
 * (`MENSAGENS_DOS_CAMPOS`) passam pela tradução; o resto sai como veio.
 */
export function traduzirDetalhes(
  detalhes: Record<string, string>,
  t: (texto: string) => string,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(detalhes).map(([k, v]) => [
      k,
      ehMensagemDosCampos(v) ? t(MENSAGENS_DOS_CAMPOS[v]) : v,
    ]),
  );
}

/** A recusa do banco na escrita de um campo vira a mensagem do campo certo. */
export function respostaDoErroDoCampo(
  error: { code?: string; message?: string } | null,
  requestId: string,
  t: (texto: string) => string,
): Response {
  if (error?.code === "23505") {
    return fail("conflict", t("Já existe um campo com esse nome."), 409, {
      requestId,
      details: { nome: t("Já existe um campo com esse nome.") },
    });
  }
  if (error?.code === "23514" && (error.message ?? "").includes("imovel_campo_opcao_em_uso")) {
    const msg = t("Algum imóvel usa uma opção que você tirou. Troque o valor nesses imóveis antes.");
    return fail("conflict", msg, 409, { requestId, details: { opcoes: msg } });
  }
  if (error?.code === "42501") {
    return fail("forbidden_role", t("Só o gestor muda os campos dos imóveis."), 403, { requestId });
  }
  if (error?.code === "23514" || error?.code === "23502") {
    return fail("validation_failed", t("Confira o campo."), 422, { requestId });
  }
  return fail("internal_error", "Erro ao salvar o campo.", 500, { requestId });
}
