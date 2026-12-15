"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { MAXIMO_DE_FOTOS } from "@/lib/catalogo/fotos";
import { moverFoto } from "@/lib/imoveis/fotos";
import { CaretLeft, CaretRight, ImageSquare, Trash, UploadSimple } from "@/lib/ui/icons";

/**
 * As fotos do imóvel: enviar, tirar e mudar a ordem. A primeira é a capa — na
 * lista e no WhatsApp, quando o agente apresenta o imóvel.
 *
 * Mover é por botão (e não só arrastar) para funcionar no celular e no teclado.
 * Toda mudança vai ao servidor e volta pelo `router.refresh()`: as URLs são
 * assinadas pela página, e a ordem que vale é a do banco.
 */
export function FotosDoImovel({
  id,
  nome,
  fotos,
  urls,
}: {
  id: string;
  nome: string;
  fotos: string[];
  urls: Record<string, string>;
}) {
  const t = useT();
  const router = useRouter();
  const [ocupado, setOcupado] = React.useState(false);
  const entradaRef = React.useRef<HTMLInputElement>(null);
  const cheio = fotos.length >= MAXIMO_DE_FOTOS;

  async function subir(arquivos: File[]) {
    setOcupado(true);
    try {
      // Uma por vez, na ordem escolhida: o servidor põe cada uma no fim.
      for (const arquivo of arquivos.slice(0, MAXIMO_DE_FOTOS - fotos.length)) {
        const form = new FormData();
        form.append("file", arquivo);
        const res = await fetch(`/api/v1/imoveis/${id}/fotos`, { method: "POST", body: form });
        if (!res.ok) {
          const json = (await res.json().catch(() => null)) as {
            error?: { message?: string };
          } | null;
          toast.error(
            `${arquivo.name}: ${json?.error?.message ?? t("não consegui enviar a foto.")}`,
          );
          break;
        }
      }
      router.refresh();
    } catch {
      toast.error(t("Não consegui enviar a foto."));
    } finally {
      setOcupado(false);
      if (entradaRef.current) entradaRef.current.value = "";
    }
  }

  async function gravar(nova: string[], aviso: string) {
    setOcupado(true);
    try {
      await apiClient.put(`/api/v1/imoveis/${id}/fotos`, { fotos: nova });
      toast.success(aviso);
      router.refresh();
    } catch (e) {
      showApiError(e);
    } finally {
      setOcupado(false);
    }
  }

  return (
    <section
      aria-labelledby="fotos-titulo"
      className="flex flex-col gap-4"
      data-testid="fotos-do-imovel"
    >
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="fotos-titulo" className="text-base font-semibold">
            {t("Fotos")}{" "}
            <span className="font-normal text-text-muted tabular-nums">
              {fotos.length}/{MAXIMO_DE_FOTOS}
            </span>
          </h2>
          <p className="mt-0.5 text-sm text-text-muted">
            {t("A primeira é a capa. JPG ou PNG, até 5 MB cada.")}
          </p>
        </div>
        <input
          ref={entradaRef}
          type="file"
          accept="image/jpeg,image/png"
          multiple
          className="sr-only"
          tabIndex={-1}
          data-testid="arquivo-foto"
          onChange={(e) => {
            const lista = Array.from(e.target.files ?? []);
            if (lista.length > 0) void subir(lista);
          }}
        />
        <Button
          type="button"
          variant="outline"
          disabled={ocupado || cheio}
          onClick={() => entradaRef.current?.click()}
          data-testid="adicionar-foto"
        >
          <UploadSimple aria-hidden className="size-4" />
          {t(ocupado ? "Enviando…" : cheio ? "Limite de fotos" : "Adicionar fotos")}
        </Button>
      </div>

      {fotos.length === 0 ? (
        <button
          type="button"
          onClick={() => entradaRef.current?.click()}
          disabled={ocupado}
          className="flex aspect-[16/7] w-full flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border text-sm text-text-muted transition-colors hover:border-accent hover:text-text focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
        >
          <ImageSquare aria-hidden className="size-8" />
          {t("Sem fotos ainda. Toque para escolher.")}
        </button>
      ) : (
        <ol className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {fotos.map((caminho, i) => (
            <li key={caminho} className="flex flex-col gap-1.5" data-testid="foto-do-imovel">
              <div className="relative overflow-hidden rounded-lg bg-surface-elevated">
                {urls[caminho] ? (
                  // URL assinada e curta, de outro host: `next/image` exigiria allowlist no build.
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={urls[caminho]}
                    alt={`${nome} — ${t("foto")} ${i + 1}`}
                    className="aspect-[4/3] w-full object-cover"
                  />
                ) : (
                  <div className="flex aspect-[4/3] items-center justify-center text-xs text-text-muted">
                    {t("Sem prévia")}
                  </div>
                )}
                {i === 0 ? (
                  <span className="absolute top-2 left-2 rounded-sm bg-bg/90 px-1.5 py-0.5 text-xs font-medium text-text">
                    {t("Capa")}
                  </span>
                ) : null}
              </div>
              <div className="flex items-center justify-between">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  disabled={ocupado || i === 0}
                  onClick={() =>
                    void gravar(
                      moverFoto(fotos, i, i - 1),
                      t(i === 1 ? "Nova capa salva" : "Ordem salva"),
                    )
                  }
                  aria-label={t(i === 1 ? "Tornar esta foto a capa" : "Mover a foto para antes")}
                >
                  <CaretLeft aria-hidden className="size-4" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  disabled={ocupado}
                  onClick={() =>
                    void gravar(
                      fotos.filter((c) => c !== caminho),
                      t("Foto removida"),
                    )
                  }
                  aria-label={t("Remover a foto")}
                  data-testid="remover-foto"
                >
                  <Trash aria-hidden className="size-4" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  disabled={ocupado || i === fotos.length - 1}
                  onClick={() =>
                    void gravar(
                      moverFoto(fotos, i, i + 1),
                      t(i === 0 ? "Nova capa salva" : "Ordem salva"),
                    )
                  }
                  aria-label={t("Mover a foto para depois")}
                >
                  <CaretRight aria-hidden className="size-4" />
                </Button>
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
