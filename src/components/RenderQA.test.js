import { render, screen, fireEvent } from "@testing-library/react";
import RenderQA from "./RenderQA";

const show = (answer) =>
  render(<RenderQA conversation={[{ question: "q", answer }]} isLoading={false} />);

const answer = {
  finalAnswer: "final",
  sources: [{ content: "coined  the\nterm", page: 7 }],
  webSources: [
    { id: 1, title: "Good page", link: "https://example.com/a" },
    { id: 2, title: "Bad link", link: "javascript:alert(1)" },
  ],
};

test("shows page, passage and web links after expanding sources", () => {
  show(answer);
  expect(screen.queryByText("PDF page 7")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: /show sources/i }));

  expect(screen.getByText("PDF page 7")).toBeTruthy();
  expect(screen.getByText("coined the term")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Good page" }).getAttribute("href")).toBe(
    "https://example.com/a",
  );
});

test("does not turn a non-web address into a link", () => {
  show(answer);
  fireEvent.click(screen.getByRole("button", { name: /show sources/i }));
  expect(screen.getByText(/Bad link/)).toBeTruthy();
  expect(screen.queryByRole("link", { name: /Bad link/ })).toBeNull();
});

test("hides the sources button when there are none", () => {
  show({ finalAnswer: "final" });
  expect(screen.queryByRole("button", { name: /sources/i })).toBeNull();
});

test("shows **bold** from the model as bold text and leaves other asterisks alone", () => {
  show({ finalAnswer: "Report in **24 hours**. 2 ** 3 * 4" });
  expect(screen.getByText("24 hours").tagName).toBe("STRONG");
  expect(screen.getByText(/2 \*\* 3 \* 4/)).toBeTruthy();
});

test("labels where the answer came from in plain words", () => {
  show({ finalAnswer: "final", strategy: "balanced", confidence: 0.62 });
  expect(screen.getByText("Document + web")).toBeTruthy();
});
