import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import axios from "axios";
import App from "./App";

jest.mock("axios", () => ({
  __esModule: true,
  default: { get: jest.fn(), post: jest.fn() },
}));
jest.mock("./utils/session", () => ({ getSessionId: () => "test-session" }));
jest.mock("speak-tts", () => ({
  __esModule: true,
  default: function Speech() {
    this.init = () => Promise.resolve({});
  },
}));
jest.mock("react-speech-recognition", () => ({
  __esModule: true,
  default: {},
  useSpeechRecognition: () => ({
    transcript: "",
    listening: false,
    resetTranscript: () => {},
  }),
}));

const pdf = (name) => new File(["x"], name, { type: "application/pdf" });
const choose = (container, ...files) =>
  fireEvent.change(container.querySelector('input[type="file"]'), { target: { files } });

beforeEach(() => {
  localStorage.clear();
  axios.get.mockReset().mockResolvedValue({ data: { ok: true } });
  axios.post.mockReset();
  jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

test("shows the title, upload area and question box", () => {
  const { container } = render(<App />);
  expect(screen.getByRole("heading", { name: "DocuRAG" })).toBeInTheDocument();
  expect(screen.getByText(/drag a PDF/i)).toBeInTheDocument();
  expect(screen.getByPlaceholderText(/ask DocuRAG/i)).toBeEnabled();
  expect(container.querySelector('input[type="file"]')).not.toHaveAttribute("multiple");
});

test("blocks questions until the new PDF is processed", async () => {
  let finish;
  axios.post.mockReturnValue(new Promise((resolve) => (finish = resolve)));
  const { container } = render(<App />);
  choose(container, pdf("new.pdf"));

  expect(await screen.findByPlaceholderText(/processing your PDF/i)).toBeDisabled();
  finish({ data: "ok" });
  expect(await screen.findByPlaceholderText(/ask DocuRAG/i)).toBeEnabled();
});

test("says why an upload failed and which document is still in use", async () => {
  axios.post.mockResolvedValueOnce({ data: "ok" });
  const { container } = render(<App />);
  choose(container, pdf("good.pdf"));
  await screen.findByText(/good\.pdf uploaded/);
  await waitFor(() => expect(screen.getByPlaceholderText(/ask DocuRAG/i)).toBeEnabled());

  axios.post.mockRejectedValueOnce(
    Object.assign(new Error("422"), { response: { data: { error: "No text found" } } }),
  );
  choose(container, pdf("scan.pdf"));
  expect(
    await screen.findByText("scan.pdf: No text found Still using good.pdf."),
  ).toBeInTheDocument();
});

test("says so when the server cannot be reached", async () => {
  axios.post.mockRejectedValueOnce(new Error("Network Error"));
  const { container } = render(<App />);
  choose(container, pdf("a.pdf"));
  expect(await screen.findByText(/a\.pdf: Could not reach the server/)).toBeInTheDocument();
});

test("loads the sample and fills in its question, without sending it", async () => {
  axios.post.mockResolvedValueOnce({ data: { ok: true } });
  render(<App />);
  fireEvent.click(screen.getByRole("button", { name: /try the sample document/i }));
  expect(await screen.findByText("data-breach-policy.pdf")).toBeInTheDocument();
  expect(axios.post.mock.calls[0][0]).toMatch(/\/sample$/);
  await waitFor(() =>
    expect(screen.getByPlaceholderText(/ask DocuRAG/i).value).toMatch(/compare with GDPR/),
  );
  expect(axios.get.mock.calls.some(([address]) => /\/chat/.test(address))).toBe(false);
});

const refusal = (error) =>
  Object.assign(new Error("401"), { response: { status: 401, data: { error } } });

test("asks for the access code, explains a wrong one and opens with the right one", async () => {
  axios.get.mockRejectedValueOnce(refusal("Please enter the access code."));
  render(<App />);
  const input = await screen.findByLabelText("Access code");

  axios.get.mockRejectedValueOnce(refusal("That access code is not correct."));
  fireEvent.change(input, { target: { value: "wrong" } });
  fireEvent.click(screen.getByRole("button", { name: "Open demo" }));
  expect(await screen.findByText("That access code is not correct.")).toBeInTheDocument();

  fireEvent.change(input, { target: { value: "right" } });
  await waitFor(() => {
    fireEvent.click(screen.getByRole("button", { name: /Open demo/ }));
    expect(axios.get).toHaveBeenCalledTimes(3);
  });
  expect(axios.get.mock.calls[2][1].headers["X-Access-Code"]).toBe("right");
  await waitFor(() =>
    expect(document.querySelector(".ant-modal-wrap")).not.toBeVisible(),
  );
});

test("does not ask for a code when the server needs none", async () => {
  render(<App />);
  await waitFor(() => expect(axios.get).toHaveBeenCalled());
  expect(screen.queryByLabelText("Access code")).toBeNull();
});
