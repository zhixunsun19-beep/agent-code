export type CodeErrorKind = "invalid" | "disabled" | "unavailable"; // pragma: allowlist secret

const MESSAGES: Record<CodeErrorKind, string> = {
  invalid: "这个二维码无效，请联系服务员",
  disabled: "这个二维码已停用，请联系服务员", // pragma: allowlist secret
  unavailable: "页面暂时打不开，请稍后再试或联系服务员",
};

/** 扫码出问题时给顾客看的提示，不报错、不白屏 */
export function CodeErrorView({ kind }: { kind: CodeErrorKind }) {
  return (
    <div className="flex min-h-dvh items-center justify-center bg-neutral-50 px-6">
      <p className="text-center text-sm text-neutral-600">{MESSAGES[kind]}</p>
    </div>
  );
}
