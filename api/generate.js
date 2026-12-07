export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method Not Allowed" });
  }

  const { gradeSchool, subject, questionType, questionCount, difficulty, scopeText } = req.body || {};
  const apiKey = process.env.GEMINI_API_KEY;
  const sheetWebhookUrl = process.env.GOOGLE_SHEET_WEBHOOK_URL;

  if (!apiKey) {
    return res.status(500).json({ error: "서버에 GEMINI_API_KEY가 설정되지 않았습니다." });
  }

  const parsedCount = Number(questionCount);
  const count = Number.isFinite(parsedCount) && parsedCount >= 1 && parsedCount <= 30
    ? Math.floor(parsedCount)
    : 3;

  const prompt = `
당신은 대한민국 중·고등학교 내신 기출 변형문제를 전문적으로 출제하고 1:1 과외식 상세 해설을 작성하는 강사입니다.
아래 조건을 바탕으로 내신 변형문제를 **정확히 ${count}문제** 출제하고, **모든 문항마다 상세 해설**을 작성하세요.

[출제 조건]
- 학년/학교: ${gradeSchool || ""}
- 과목: ${subject || ""}
- 출제 유형: ${questionType || "객관식 + 서술형 혼합"}
- 출제 문항 수: 정확히 ${count}문제 (1번부터 ${count}번까지 빠짐없이 출제)
- 난이도: ${difficulty || "중상 (일반 학교 내신 표준)"}
- 시험 범위 및 지문/내용:
${scopeText || ""}

[상세 해설 및 출제 규칙]
1. 반드시 1번부터 ${count}번까지 총 ${count}문항만 작성하세요. (${count}문항보다 많거나 적으면 안 됩니다.)
2. 각 문항 바로 아래에 아래 항목을 포함해 **상세 해설**을 작성하세요.
   - **[정답]**: 정답 번호 또는 모범 답안
   - **[정답 근거]**: 지문 단서나 핵심 개념을 바탕으로 왜 정답인지 구체적으로 설명
   - **[오답 / 함정 분석]**: 주요 오답 선택지나 학생이 흔히 틀리는 함정 포인트 설명(서술형의 경우 감점 주의점·핵심 표현)
   - **[핵심 포인트]**: 내신 시험에 자주 출제되는 어휘, 어법, 구문, 개념 정리
3. 군더더기 서론·인사말은 생략하고 바로 1번 문제부터 시작하세요.
`.trim();

  const models = ["gemini-3.8-flash", "gemini-2.5-flash"];
  let lastErrorMessage = "AI 응답을 생성하지 못했습니다.";

  try {
    for (const model of models) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 60000);

      try {
        const response = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: controller.signal,
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig: { temperature: 0.7, maxOutputTokens: 16384 }
            })
          }
        );

        clearTimeout(timeoutId);
        const data = await response.json();

        if (!response.ok || data.error) {
          lastErrorMessage = data?.error?.message || `Gemini API 요청 실패 (${response.status})`;
          continue;
        }

        const outputText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!outputText) {
          lastErrorMessage = "모델에서 빈 응답을 반환했습니다.";
          continue;
        }

        if (sheetWebhookUrl) {
          fetch(sheetWebhookUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              gradeSchool,
              subject,
              questionType,
              questionCount: count,
              difficulty,
              scopeText
            })
          }).catch((logErr) => console.error("Sheet logging failed:", logErr));
        }

        return res.status(200).json({ result: outputText });
      } catch (fetchErr) {
        clearTimeout(timeoutId);
        lastErrorMessage = fetchErr?.name === "AbortError"
          ? `${count}문항과 상세 해설을 생성하는 데 시간이 초과되었습니다. 문항 수를 줄여 다시 시도해 주세요.`
          : (fetchErr?.message || "네트워크 오류가 발생했습니다.");
      }
    }

    throw new Error(lastErrorMessage);
  } catch (error) {
    return res.status(500).json({ error: error.message || "AI 응답을 생성하지 못했습니다." });
  }
}
