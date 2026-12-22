/**
 * POST /api/v1/imoveis/importar — a planilha de imóveis (CSV ou XLSX) cria e
 *      atualiza imóveis pelo código (ticket M04).
 * GET  /api/v1/imoveis/importar — a planilha com os imóveis de hoje, para editar
 *      e reenviar (sem imóveis, o cabeçalho e uma linha de exemplo).
 *
 * Módulo opcional `imobiliario` (ADR-0002): sem ele instalado, 404. Só o gestor
 * (manager para cima): a planilha mexe em todos os imóveis de uma vez, e o
 * corretor com "pode cadastrar" ligado continua cadastrando um a um pela tela.
 *
 * Ator e organização vêm da sessão, nunca do formulário. O que acontece no
 * banco mora em `lib/imoveis/importacao.ts` (provado em
 * `tests/invariants/imobiliario-importacao.test.ts`).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { lerCorpoComTeto } from "@/lib/api/corpo-com-teto";
import { comIdDaRequisicao, fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { importarPlanilhaDeImoveis } from "@/lib/imoveis/importacao";
import { planilhaDosImoveis } from "@/lib/imoveis/planilha";
import { portaDoImovel } from "@/lib/imoveis/portao";
import { lerCampos, lerImoveis } from "@/lib/imoveis/servidor";
import { IMPORT_MAX_BYTES } from "@/lib/planilha/ler-arquivo";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const porta = await portaDoImovel("manager", requestId);
  if (!porta.ok) return porta.response;

  const limite = `${porta.t("Arquivo maior que")} ${Math.floor(IMPORT_MAX_BYTES / 1024 / 1024)} MB.`;
  // 64 KB de folga para o envelope do formulário; o arquivo é conferido de novo na leitura.
  const corpo = await lerCorpoComTeto(req, IMPORT_MAX_BYTES + 64 * 1024, { requestId, acimaDoTeto: limite });
  if (!corpo.ok) return corpo.response;

  let arquivo: File;
  try {
    const f = (await corpo.corpo.formData()).get("file");
    if (!(f instanceof File)) throw new Error("sem arquivo");
    arquivo = f;
  } catch {
    return fail("validation_failed", porta.t("Escolha a planilha (.csv ou .xlsx) para enviar."), 422, { requestId });
  }

  const r = await importarPlanilhaDeImoveis(createAdminClient(), {
    orgId: porta.orgId,
    userId: porta.userId,
    nomeDoArquivo: arquivo.name ?? "",
    bytes: await arquivo.arrayBuffer(),
  });
  if (!r.ok) return fail(r.codigo, r.mensagem, r.status, { requestId });

  await audit({
    organizationId: porta.orgId,
    actorUserId: porta.userId,
    action: "imovel.imported",
    resourceType: "imoveis_importacoes",
    resourceId: r.resultado.importacao_id,
    requestId,
    metadata: {
      total_linhas: r.resultado.total_linhas,
      criados: r.resultado.criados,
      atualizados: r.resultado.atualizados,
      erros: r.resultado.erros.length,
    },
  });

  return ok(r.resultado, { requestId });
}

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const porta = await portaDoImovel("manager", requestId);
  if (!porta.ok) return porta.response;

  const db = await createClient();
  const [imoveis, campos] = await Promise.all([lerImoveis(db, porta.orgId), lerCampos(db, porta.orgId)]);
  if (!imoveis.ok || !campos.ok) {
    return fail("internal_error", "Erro ao montar a planilha.", 500, { requestId });
  }

  return comIdDaRequisicao(
    new Response(planilhaDosImoveis(imoveis.imoveis, campos.campos), {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": 'attachment; filename="imoveis.csv"',
        "cache-control": "no-store",
      },
    }),
    requestId,
  );
}
