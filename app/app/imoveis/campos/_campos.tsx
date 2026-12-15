"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import {
  campoSchema,
  ehMensagemDosCampos,
  mensagensDoCampo,
  MENSAGENS_DOS_CAMPOS,
  ROTULO_DO_TIPO_DE_CAMPO,
  TIPOS_DE_CAMPO,
  type CampoPersonalizado,
  type TipoDeCampo,
} from "@/lib/imoveis/campos";
import { CaretDown, CaretUp, PencilSimple, Plus, Trash } from "@/lib/ui/icons";

import { CLASSE_DO_SELECT } from "../_formulario";

/**
 * Os campos personalizados da imobiliária (M03): criar, editar, ordenar e
 * apagar. Quem decide é o banco (RLS de `imoveis_campos`, só `manager`+);
 * a tela confere antes com o MESMO `campoSchema` da rota, para a mensagem
 * sair embaixo do campo sem ida ao servidor.
 */
export function CamposPersonalizados({
  campos,
  uso,
}: {
  campos: CampoPersonalizado[];
  uso: Record<string, number>;
}) {
  const t = useT();
  const router = useRouter();
  const [ordem, setOrdem] = React.useState(campos);
  const [editando, setEditando] = React.useState<CampoPersonalizado | "novo" | null>(null);
  const [apagando, setApagando] = React.useState<CampoPersonalizado | null>(null);
  const [ocupado, setOcupado] = React.useState(false);

  // Lista nova do servidor (depois do `router.refresh()`): a ordem local a
  // acompanha. Ajuste durante o render, e não num efeito — o padrão do React
  // para estado derivado de prop, sem render em cascata.
  const [recebidos, setRecebidos] = React.useState(campos);
  if (campos !== recebidos) {
    setRecebidos(campos);
    setOrdem(campos);
  }

  async function mover(indice: number, passo: -1 | 1) {
    const destino = indice + passo;
    if (destino < 0 || destino >= ordem.length) return;
    const anterior = ordem;
    const nova = [...ordem];
    [nova[indice], nova[destino]] = [nova[destino]!, nova[indice]!];
    setOrdem(nova);
    setOcupado(true);
    try {
      await apiClient.put("/api/v1/imoveis/campos/ordem", { ids: nova.map((c) => c.id) });
      toast.success(t("Ordem salva"));
      router.refresh();
    } catch (e) {
      setOrdem(anterior);
      showApiError(e);
    } finally {
      setOcupado(false);
    }
  }

  async function apagar(campo: CampoPersonalizado) {
    setOcupado(true);
    try {
      await apiClient.delete(`/api/v1/imoveis/campos/${campo.id}`);
      toast.success(t("Campo apagado"));
      setOrdem((atual) => atual.filter((c) => c.id !== campo.id));
      router.refresh();
    } catch (e) {
      showApiError(e);
    } finally {
      setOcupado(false);
      setApagando(null);
    }
  }

  const usoDe = (c: CampoPersonalizado) => uso[c.id] ?? 0;

  return (
    <section aria-labelledby="titulo-campos-personalizados" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="titulo-campos-personalizados" className="text-base font-semibold">
            {t("Campos personalizados")}
          </h2>
          <p className="text-sm text-text-muted">
            {t("A ordem aqui é a ordem no cadastro do imóvel.")}
          </p>
        </div>
        {ordem.length > 0 ? (
          <Button onClick={() => setEditando("novo")} data-testid="novo-campo">
            <Plus aria-hidden className="size-4" />
            {t("Novo campo")}
          </Button>
        ) : null}
      </div>

      {ordem.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border px-6 py-10 text-center">
          <p className="font-medium">{t("Nenhum campo personalizado ainda")}</p>
          <p className="mx-auto mt-1 max-w-[50ch] text-sm text-text-muted">
            {t(
              "Um campo marcado como 'usar na busca' vira filtro da atendente de IA: o cliente pede piscina, ela só oferece imóvel com piscina.",
            )}
          </p>
          <Button className="mt-4" onClick={() => setEditando("novo")}>
            <Plus aria-hidden className="size-4" />
            {t("Criar campo")}
          </Button>
        </div>
      ) : (
        <ol className="flex flex-col divide-y divide-border rounded-lg border border-border">
          {ordem.map((c, i) => (
            <li
              key={c.id}
              data-testid="campo-personalizado"
              className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="truncate text-sm font-medium">{c.nome}</h3>
                  {c.usar_na_busca ? <Badge variant="info">{t("Na busca")}</Badge> : null}
                </div>
                <p className="mt-0.5 text-xs text-text-muted">
                  <span>{t(ROTULO_DO_TIPO_DE_CAMPO[c.tipo])}</span>
                  {c.opcoes && c.opcoes.length > 0 ? (
                    <>
                      {" — "}
                      <span>{c.opcoes.join(" · ")}</span>
                    </>
                  ) : null}
                </p>
                <p className="mt-0.5 text-xs text-text-muted tabular-nums">
                  {usoDe(c) === 0
                    ? t("Nenhum imóvel preenchido")
                    : `${t("Preenchido em")} ${usoDe(c)} ${t(usoDe(c) === 1 ? "imóvel" : "imóveis")}`}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1 self-end sm:self-auto">
                <Button
                  variant="ghost"
                  size="icon"
                  disabled={ocupado || i === 0}
                  onClick={() => void mover(i, -1)}
                  aria-label={`${t("Subir o campo")} ${c.nome}`}
                >
                  <CaretUp aria-hidden className="size-4" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  disabled={ocupado || i === ordem.length - 1}
                  onClick={() => void mover(i, 1)}
                  aria-label={`${t("Descer o campo")} ${c.nome}`}
                >
                  <CaretDown aria-hidden className="size-4" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  disabled={ocupado}
                  onClick={() => setEditando(c)}
                  aria-label={`${t("Editar o campo")} ${c.nome}`}
                >
                  <PencilSimple aria-hidden className="size-4" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  disabled={ocupado}
                  onClick={() => setApagando(c)}
                  aria-label={`${t("Apagar o campo")} ${c.nome}`}
                  className="hover:bg-error-bg hover:text-error-fg"
                >
                  <Trash aria-hidden className="size-4" />
                </Button>
              </div>
            </li>
          ))}
        </ol>
      )}

      <Dialog open={editando !== null} onOpenChange={(aberto) => !aberto && setEditando(null)}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
          {editando !== null ? (
            <FormularioDoCampo
              campo={editando === "novo" ? null : editando}
              aoSalvar={() => {
                setEditando(null);
                router.refresh();
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>

      <AlertDialog open={apagando !== null} onOpenChange={(aberto) => !aberto && setApagando(null)}>
        <AlertDialogContent>
          {apagando ? (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  {t("Apagar o campo")} “{apagando.nome}”?
                </AlertDialogTitle>
                <AlertDialogDescription>
                  {usoDe(apagando) === 0
                    ? t("Nenhum imóvel tem valor neste campo.")
                    : `${t("O valor dele sai de")} ${usoDe(apagando)} ${t(usoDe(apagando) === 1 ? "imóvel" : "imóveis")}. ${t("Isso não se desfaz.")}`}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel disabled={ocupado}>{t("Cancelar")}</AlertDialogCancel>
                <AlertDialogAction
                  disabled={ocupado}
                  onClick={(e) => {
                    e.preventDefault();
                    void apagar(apagando);
                  }}
                  className="bg-error text-destructive-foreground hover:brightness-95"
                >
                  {t("Apagar campo")}
                </AlertDialogAction>
              </AlertDialogFooter>
            </>
          ) : null}
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

/** As mensagens (do `campoSchema` ou da API) no idioma da tela. */
function traduzirErros(erros: Record<string, unknown>, t: (s: string) => string) {
  const saida: Record<string, string> = {};
  for (const [campo, msg] of Object.entries(erros)) {
    if (typeof msg !== "string") continue;
    saida[campo] = ehMensagemDosCampos(msg) ? t(MENSAGENS_DOS_CAMPOS[msg]) : msg;
  }
  return saida;
}

function FormularioDoCampo({
  campo,
  aoSalvar,
}: {
  campo: CampoPersonalizado | null;
  aoSalvar: () => void;
}) {
  const t = useT();
  const [nome, setNome] = React.useState(campo?.nome ?? "");
  const [tipo, setTipo] = React.useState<TipoDeCampo | "">(campo?.tipo ?? "");
  const [opcoes, setOpcoes] = React.useState((campo?.opcoes ?? []).join("\n"));
  const [naBusca, setNaBusca] = React.useState(campo?.usar_na_busca ?? false);
  const [erros, setErros] = React.useState<Record<string, string>>({});
  const [salvando, setSalvando] = React.useState(false);

  const corpo = () => ({
    nome,
    tipo: tipo || undefined,
    ...(tipo === "lista"
      ? {
          opcoes: opcoes
            .split("\n")
            .map((o) => o.trim())
            .filter((o) => o !== ""),
        }
      : {}),
    usar_na_busca: tipo === "texto" ? false : naBusca,
  });

  async function salvar(e: React.FormEvent) {
    e.preventDefault();
    const lido = campoSchema.safeParse(corpo());
    if (!lido.success) {
      setErros(traduzirErros(mensagensDoCampo(lido.error), t));
      return;
    }
    setSalvando(true);
    try {
      if (campo) {
        const { tipo: _tipo, ...semTipo } = lido.data;
        await apiClient.put(`/api/v1/imoveis/campos/${campo.id}`, semTipo);
        toast.success(t("Campo salvo"));
      } else {
        await apiClient.post("/api/v1/imoveis/campos", lido.data);
        toast.success(t("Campo criado"));
      }
      aoSalvar();
    } catch (erro) {
      if (erro instanceof ApiError && (erro.status === 422 || erro.status === 409)) {
        setErros(traduzirErros(erro.details ?? {}, t));
      }
      showApiError(erro);
    } finally {
      setSalvando(false);
    }
  }

  const erroDe = (chave: string) =>
    erros[chave] ? (
      <p id={`campo-${chave}-erro`} role="alert" className="mt-1 text-xs text-error-fg">
        {erros[chave]}
      </p>
    ) : null;

  return (
    <form onSubmit={salvar} noValidate className="flex flex-col gap-5">
      <DialogHeader>
        <DialogTitle>{t(campo ? "Editar campo" : "Novo campo")}</DialogTitle>
        <DialogDescription>
          {t("O campo aparece no cadastro e na ficha de todo imóvel.")}
        </DialogDescription>
      </DialogHeader>

      <div>
        <Label htmlFor="campo-nome" className="mb-1.5 block text-sm font-medium">
          {t("Nome")}
        </Label>
        <Input
          id="campo-nome"
          value={nome}
          maxLength={60}
          placeholder={t("Ex.: Piscina")}
          onChange={(e) => setNome(e.target.value)}
          aria-invalid={erros.nome ? true : undefined}
          aria-describedby={erros.nome ? "campo-nome-erro" : undefined}
        />
        {erroDe("nome")}
      </div>

      <div>
        <Label htmlFor="campo-tipo" className="mb-1.5 block text-sm font-medium">
          {t("Tipo")}
        </Label>
        <select
          id="campo-tipo"
          value={tipo}
          disabled={campo !== null}
          onChange={(e) => setTipo(e.target.value as TipoDeCampo | "")}
          className={CLASSE_DO_SELECT}
          aria-invalid={erros.tipo ? true : undefined}
          aria-describedby={erros.tipo ? "campo-tipo-erro" : undefined}
        >
          <option value="">{t("Escolha")}</option>
          {TIPOS_DE_CAMPO.map((tp) => (
            <option key={tp} value={tp}>
              {t(ROTULO_DO_TIPO_DE_CAMPO[tp])}
            </option>
          ))}
        </select>
        {erros.tipo ? (
          erroDe("tipo")
        ) : campo ? (
          <p className="mt-1 text-xs text-text-muted">{t("O tipo não muda depois de criado.")}</p>
        ) : null}
      </div>

      {tipo === "lista" ? (
        <div>
          <Label htmlFor="campo-opcoes" className="mb-1.5 block text-sm font-medium">
            {t("Opções")}
          </Label>
          <Textarea
            id="campo-opcoes"
            value={opcoes}
            rows={4}
            onChange={(e) => setOpcoes(e.target.value)}
            aria-invalid={erros.opcoes ? true : undefined}
            aria-describedby={erros.opcoes ? "campo-opcoes-erro" : "campo-opcoes-dica"}
          />
          {erros.opcoes ? (
            erroDe("opcoes")
          ) : (
            <p id="campo-opcoes-dica" className="mt-1 text-xs text-text-muted">
              {t("Uma por linha. Ex.: Manhã, Tarde")}
            </p>
          )}
        </div>
      ) : null}

      {/* Texto livre não vira filtro (M03): o controle nem aparece. */}
      {tipo !== "texto" ? (
        <div className="flex items-start gap-3">
          <input
            id="campo-busca"
            type="checkbox"
            checked={naBusca}
            onChange={(e) => setNaBusca(e.target.checked)}
            className="mt-0.5 size-4 shrink-0 accent-accent"
          />
          <div>
            <label htmlFor="campo-busca" className="text-sm font-medium">
              {t("Usar na busca")}
            </label>
            <p className="text-xs text-text-muted">
              {t("A atendente de IA pode filtrar os imóveis por este campo.")}
            </p>
            {erroDe("usar_na_busca")}
          </div>
        </div>
      ) : null}

      <DialogFooter className="gap-2">
        <Button type="submit" disabled={salvando}>
          {t(salvando ? "Salvando…" : campo ? "Salvar campo" : "Criar campo")}
        </Button>
      </DialogFooter>
    </form>
  );
}
