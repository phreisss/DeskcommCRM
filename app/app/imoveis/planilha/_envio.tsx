"use client";

import * as React from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { numerosDaImportacao } from "@/lib/imoveis/planilha";
import { DownloadSimple, UploadSimple } from "@/lib/ui/icons";

interface Resultado {
  total_linhas: number;
  criados: number;
  atualizados: number;
  erros: Array<{ linha: number; motivo: string }>;
  colunas_ignoradas: string[];
}

/** Quantas linhas recusadas a tela lista antes de resumir o resto. */
const ERROS_NA_TELA = 50;

/**
 * Baixar a planilha e enviar a editada (ticket M04).
 *
 * O resultado fica NA TELA, não num aviso que some em segundos: quem importou
 * 300 imóveis precisa ler quais linhas não entraram e por quê (o mesmo
 * cuidado da importação do catálogo, `app/app/products/_client.tsx`). A
 * planilha recusada inteira (sem a coluna Código, arquivo grande demais) mostra
 * a frase da rota no mesmo lugar.
 */
export function PlanilhaDeImoveis() {
  const t = useT();
  const router = useRouter();
  const campoRef = React.useRef<HTMLInputElement>(null);
  const [arquivo, setArquivo] = React.useState<File | null>(null);
  const [enviando, setEnviando] = React.useState(false);
  const [resultado, setResultado] = React.useState<Resultado | null>(null);
  const [recusa, setRecusa] = React.useState<string | null>(null);

  async function enviar(e: React.FormEvent) {
    e.preventDefault();
    if (!arquivo) return;
    setEnviando(true);
    setResultado(null);
    setRecusa(null);
    try {
      const form = new FormData();
      form.append("file", arquivo);
      const res = await fetch("/api/v1/imoveis/importar", { method: "POST", body: form });
      const json = (await res.json().catch(() => ({}))) as { data?: Resultado; error?: { message?: string } };
      if (!res.ok || !json.data) {
        setRecusa(json.error?.message ?? t("Não consegui ler essa planilha."));
        return;
      }
      setResultado(json.data);
      setArquivo(null);
      if (campoRef.current) campoRef.current.value = "";
      router.refresh();
    } catch {
      setRecusa(t("Não consegui enviar o arquivo. Confira a conexão e tente de novo."));
    } finally {
      setEnviando(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="divide-y divide-border rounded-lg border border-border">
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-4 py-4">
          <div className="min-w-0 max-w-prose">
            <p className="text-sm font-medium">{t("Baixar a planilha")}</p>
            <p className="mt-0.5 text-xs text-text-muted">
              {t("Vem com todos os imóveis de hoje e uma coluna para cada campo personalizado. Sem imóveis, vem com uma linha de exemplo.")}
            </p>
          </div>
          {/* Rota que devolve `content-disposition: attachment`: é download, não
              navegação — `<Link>` do Next faria navegação de cliente. */}
          <Button asChild variant="outline">
            <a href="/api/v1/imoveis/importar" download="imoveis.csv">
              <DownloadSimple aria-hidden className="size-4" />
              {t("Baixar planilha")}
            </a>
          </Button>
        </div>

        <form onSubmit={(e) => void enviar(e)} className="flex flex-col gap-3 px-4 py-4">
          <div className="max-w-prose">
            <label htmlFor="planilha-para-enviar" className="text-sm font-medium">
              {t("Planilha para enviar")}
            </label>
            <p id="planilha-ajuda" className="mt-0.5 text-xs text-text-muted">
              {t("CSV ou XLSX, até 2 MB e 2.000 linhas. Célula vazia apaga o valor; coluna que não está na planilha fica como está.")}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <input
              ref={campoRef}
              id="planilha-para-enviar"
              type="file"
              accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              aria-describedby="planilha-ajuda"
              disabled={enviando}
              onChange={(e) => {
                setArquivo(e.target.files?.[0] ?? null);
                setRecusa(null);
              }}
              className="min-w-0 flex-1 text-sm text-text-muted file:mr-3 file:cursor-pointer file:rounded-md file:border file:border-border file:bg-surface-elevated file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-text hover:file:bg-surface disabled:opacity-60"
            />
            <Button type="submit" disabled={!arquivo || enviando}>
              <UploadSimple aria-hidden className="size-4" />
              {enviando ? t("Enviando…") : t("Enviar planilha")}
            </Button>
          </div>
        </form>
      </div>

      {recusa ? (
        <p role="alert" className="rounded-lg border border-destructive/40 px-4 py-3 text-sm text-destructive">
          {recusa}
        </p>
      ) : null}

      {resultado ? (
        <section
          data-testid="resultado-da-importacao"
          aria-labelledby="titulo-resultado"
          aria-live="polite"
          className="rounded-lg border border-border px-4 py-4 text-sm"
        >
          <h2 id="titulo-resultado" className="font-medium tabular-nums">
            {numerosDaImportacao({ ...resultado, com_erro: resultado.erros.length }, t)}
          </h2>
          <p className="mt-0.5 text-xs text-text-muted tabular-nums">
            {resultado.total_linhas} {t(resultado.total_linhas === 1 ? "linha na planilha" : "linhas na planilha")}
          </p>

          {resultado.colunas_ignoradas.length > 0 ? (
            <p className="mt-3 text-text-muted">
              {t("Não usei estas colunas:")} {resultado.colunas_ignoradas.join(", ")}.
            </p>
          ) : null}

          {resultado.erros.length > 0 ? (
            <div className="mt-4">
              <p className="font-medium">{t("Linhas que não entraram")}</p>
              <ul className="mt-2 divide-y divide-border border-y border-border">
                {resultado.erros.slice(0, ERROS_NA_TELA).map((e) => (
                  <li key={`${e.linha}-${e.motivo}`} className="flex gap-4 py-2">
                    <span className="w-16 shrink-0 tabular-nums text-text-muted">
                      {t("Linha")} {e.linha}
                    </span>
                    <span className="min-w-0 wrap-anywhere">{e.motivo}</span>
                  </li>
                ))}
              </ul>
              {resultado.erros.length > ERROS_NA_TELA ? (
                <p className="mt-2 text-text-muted tabular-nums">
                  {t("…e mais")} {resultado.erros.length - ERROS_NA_TELA}.
                </p>
              ) : null}
              <p className="mt-3 text-xs text-text-muted">
                {t("Corrija essas linhas na planilha e envie de novo: as que já entraram só são atualizadas, não duplicam.")}
              </p>
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
