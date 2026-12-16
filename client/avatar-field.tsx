import { useRef, useState, type ReactNode } from "react";
import { copyText } from "@getpaseo/plugin/client/ui";
import { Platform, Pressable, View } from "react-native";
import { avatarDimensions, avatarLimit, parseAvatar, type AvatarChange } from "../shared/avatar";
import type { Bot, Profile } from "../shared/bots";
import { useAvatarPack, type AssistantData } from "./data";
import { Button, ModalText, Portrait, Status, row, wrapRow, useUiMetrics, type Theme } from "./ui";
import { avatarPrompt } from "./strings";
import { makePack } from "./web-portrait";

type Candidate = {
  file: NonNullable<AvatarChange["file"]>;
  pack: ReturnType<typeof parseAvatar>;
  revision: string;
};

export function useAvatarDraft(bot?: Bot) {
  const [saved] = useState(bot?.avatar);
  const [custom, select] = useState(Boolean(saved));
  const [candidate, setCandidate] = useState<Candidate>();
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(0);
  const expected = saved?.revision ?? null;
  const change = custom ? candidate && { expected, file: candidate.file } : saved && { expected, file: null };
  return {
    saved, custom, select, candidate, setCandidate, busy, setBusy, loaded, setLoaded, change,
    blocked: busy || (custom && (candidate ? loaded !== 3 : !saved)),
  };
}

export function AvatarField({ theme, data: { t }, profile, draft, children, pending, id, hostId }: {
  theme: Theme; data: AssistantData; profile: Profile; draft: ReturnType<typeof useAvatarDraft>;
  children: ReactNode; pending: boolean; id?: string; hostId?: string;
}) {
  const { target, fontSize, fontFamily } = useUiMetrics();
  const { saved, custom, select, candidate, setCandidate, busy, setBusy, loaded, setLoaded } = draft;
  const savedPack = useAvatarPack(id, hostId, saved?.revision);
  const [error, setError] = useState("");
  const [prompt, setPrompt] = useState("");
  const [copied, setCopied] = useState(false);
  const [guide, setGuide] = useState(false);
  const layers = useRef<HTMLInputElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const web = Platform.OS === "web" && typeof document !== "undefined";
  const pack = candidate ?? (saved && savedPack.data && { pack: savedPack.data, revision: saved.revision });
  const disabled = pending || busy;
  async function read(file: File) {
    setBusy(true);
    setError("");
    try {
      if (file.size > avatarLimit) throw new Error("avatarLarge");
      const json = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
      const pack = parseAvatar(json);
      await Promise.all(Object.entries(pack.layers).map(async ([key, url]) => {
        const image = new Image();
        image.src = url;
        await image.decode();
        if (key === "face" || key === "flat") {
          const canvas = document.createElement("canvas");
          canvas.width = image.naturalWidth;
          canvas.height = image.naturalHeight;
          const context = canvas.getContext("2d")!;
          context.drawImage(image, 0, 0);
          const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
          if (!data.some((v, i) => i % 4 === 3 && v > 0)) throw new Error();
        }
      }));
      setLoaded(0);
      setCandidate({ file: { name: file.name, json }, pack, revision: crypto.getRandomValues(new Uint32Array(4)).join("-") });
      setPrompt("");
    } catch (err) {
      const reason = err instanceof Error ? err.message : "";
      const key = reason === "avatarLarge" || reason === "avatarVersion" || reason === "avatarExternal" ? reason : "avatarInvalid";
      setError(file.name + " · " + t(key));
    } finally {
      setBusy(false);
    }
  }
  function example() {
    return makePack("square", "#83CBAC", "#15231D", 72);
  }
  async function copy() {
    const { format, version, rig } = example();
    const text = avatarPrompt + "\n" + JSON.stringify({ format, version, rig, layers: { face: "...", eyes: "...", flat: "..." } });
    setPrompt(text);
    try { await copyText(text); setCopied(true); } catch { setCopied(false); }
  }
  async function convert(files: File[]) {
    setBusy(true);
    setError("");
    try {
      if (files.length !== 2) throw new Error();
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 256;
      const context = canvas.getContext("2d")!;
      const result = example();
      for (const key of ["face", "eyes"] as const) {
        const file = files.find((item) => item.name.toLowerCase() === key + ".png");
        if (!file || file.size > avatarLimit) throw new Error();
        const url = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });
        if (!url.startsWith("data:image/png;") || String(avatarDimensions(url)) !== "256,256") throw new Error();
        const image = new Image();
        image.src = url;
        await image.decode();
        context.drawImage(image, 0, 0);
        result.layers[key] = url;
      }
      result.layers.flat = canvas.toDataURL();
      download(parseAvatar(JSON.stringify(result)));
    } catch {
      setError(t("avatarConvertHelp"));
    } finally {
      setBusy(false);
    }
  }
  function download(pack: ReturnType<typeof parseAvatar>) {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([JSON.stringify(pack)], { type: "application/json" }));
    link.download = "avatar.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
  return <>
    <View style={{ gap: 8 }}>
      <ModalText theme={theme} strong size="caption">{t("avatar")}</ModalText>
      <View style={{ ...row, padding: 3, borderRadius: 7, backgroundColor: theme.colors.surface1, borderWidth: 1, borderColor: theme.colors.border }}>
        {[false, true].map((value) => <Pressable key={String(value)} accessibilityRole="button" aria-pressed={custom === value}
          accessibilityState={{ selected: custom === value }} disabled={disabled} onPress={() => select(value)}
          style={{ flex: 1, minHeight: target, borderRadius: 5, justifyContent: "center", alignItems: "center",
            backgroundColor: custom === value ? theme.colors.surface2 : "transparent" }}>
          <ModalText theme={theme} strong={custom === value} muted={custom !== value}>{t(value ? "avatarCustom" : "avatarPreset")}</ModalText>
        </Pressable>)}
      </View>
    </View>
    {!custom ? <>
      {children}
      {saved && <ModalText theme={theme} muted size="caption">{t("avatarRemove")}</ModalText>}
    </> : <View style={{ gap: 8 }}>
      {(candidate || saved) && <ModalText theme={theme} numberOfLines={1}>{candidate?.file.name ?? saved?.name}</ModalText>}
      <Status theme={theme} text={error || (!candidate && savedPack.isError ? t("avatarUnavailable") : "")} />
      {web ? <View style={{ ...wrapRow, gap: 8 }}>
        <input hidden type="file" accept=".json,application/json" ref={input} onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void read(file);
        }} />
        <Button theme={theme} outline busy={busy} disabled={disabled} icon="Upload"
          label={t(candidate ? "avatarChange" : saved ? "avatarReplace" : "avatarChoose")} onPress={() => input.current?.click()} />
        <Button theme={theme} quiet label={t("avatarCopy")} icon="Copy" disabled={disabled} onPress={() => void copy()} />
      </View> : <ModalText theme={theme} muted>{t("avatarNative")}</ModalText>}
      {pack && <View style={{ ...wrapRow, gap: 16, alignItems: "flex-end" }}>
        {[30, 72].map((size, i) => <View key={size} style={{ alignItems: "center", gap: 8 }}>
          <Portrait bot={profile} size={size} custom={pack} onPreview={candidate ? (success) => {
            if (success) setLoaded((value) => value | (1 << i));
            else { setCandidate(undefined); setError(t("avatarInvalid")); }
          } : undefined} />
          <ModalText theme={theme} muted size="caption">{t(i ? "avatarOpening" : "avatarSidebar")}</ModalText>
        </View>)}
      </View>}
      {pack && <ModalText theme={theme} muted size="caption">{t(candidate ? loaded === 3 ? "avatarReady" : "loading" : "avatarSaved")}</ModalText>}
      {saved && <Button theme={theme} quiet disabled={disabled} label={t("avatarRestore")} onPress={() => select(false)} />}
      {web && !pack && !prompt && <ModalText theme={theme} muted size="caption">{t("avatarHint")}</ModalText>}
      {prompt && <>
        <ModalText theme={theme} size="caption">{t(copied ? "avatarCopied" : "avatarManual")}</ModalText>
        <textarea readOnly aria-label={t("avatarCopy")} value={prompt} onFocus={(e) => e.target.select()}
          style={{ fontSize, fontFamily, color: theme.colors.foreground, background: theme.colors.surface1,
            border: "1px solid " + theme.colors.border, borderRadius: 6, padding: 8, height: 104, resize: "vertical" }} />
        <Button theme={theme} quiet label={t("avatarGuide")} onPress={() => setGuide(!guide)} />
        {guide && <>
          <ModalText theme={theme} muted size="caption">{t("avatarLayers")}</ModalText>
          <Button theme={theme} outline label={t("avatarExample")} onPress={() => download(example())} />
          <ModalText theme={theme} muted size="caption">{t("avatarConvertHelp")}</ModalText>
          <input hidden type="file" multiple accept="image/png" ref={layers} onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = "";
            if (files.length) void convert(files);
          }} />
          <Button theme={theme} outline disabled={disabled} label={t("avatarConvert")} onPress={() => layers.current?.click()} />
        </>}
      </>}
    </View>}
  </>;
}
