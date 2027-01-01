import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import axios from "axios";
import SpeechRecognition from "react-speech-recognition";
import ChatComponent from "./ChatComponent";

// Stand-ins for the browser's microphone and speech output.
const mockVoice = { transcript: "", listening: false };
const mockSpeech = { ready: true, cancel: jest.fn(), finishSpeaking: null };

jest.mock("axios", () => ({ __esModule: true, default: { get: jest.fn() } }));
jest.mock("../utils/session", () => ({ getSessionId: () => "test-session" }));
jest.mock("speak-tts", () => ({
  __esModule: true,
  default: function Speech() {
    this.init = () =>
      mockSpeech.ready ? Promise.resolve({}) : Promise.reject(new Error("unsupported"));
    this.speak = () => new Promise((resolve) => (mockSpeech.finishSpeaking = resolve));
    this.cancel = () => mockSpeech.cancel();
  },
}));
jest.mock("react-speech-recognition", () => ({
  __esModule: true,
  default: { startListening: jest.fn(), stopListening: jest.fn(), abortListening: jest.fn() },
  useSpeechRecognition: () => ({ ...mockVoice, resetTranscript: () => {} }),
}));

const handleResp = jest.fn();
const ui = () => <ChatComponent handleResp={handleResp} isLoading={false} setIsLoading={() => {}} />;
const toggleVoice = () => fireEvent.click(screen.getByRole("button", { name: /voice/i }));

async function start() {
  const view = render(ui());
  await act(async () => {}); // let speech finish loading
  return view;
}

async function hear(view, text) {
  Object.assign(mockVoice, { transcript: text, listening: false });
  await act(async () => view.rerender(ui()));
}

beforeEach(() => {
  jest.clearAllMocks();
  Object.assign(mockVoice, { transcript: "", listening: false });
  Object.assign(mockSpeech, { ready: true, finishSpeaking: null });
  axios.get.mockResolvedValue({ data: { finalAnswer: "answer" } });
  jest.spyOn(console, "log").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
});

test("listens again after reading an answer while voice mode is on", async () => {
  const view = await start();
  toggleVoice();
  await hear(view, "a question");
  await waitFor(() => expect(mockSpeech.finishSpeaking).toBeTruthy());
  await act(async () => mockSpeech.finishSpeaking());
  expect(SpeechRecognition.startListening).toHaveBeenCalledTimes(1);
});

test("turning voice off mid-answer stops speech and keeps the microphone off", async () => {
  const view = await start();
  toggleVoice();
  await hear(view, "a question");
  await waitFor(() => expect(mockSpeech.finishSpeaking).toBeTruthy());
  toggleVoice();
  expect(mockSpeech.cancel).toHaveBeenCalled();
  await act(async () => mockSpeech.finishSpeaking());
  expect(SpeechRecognition.startListening).not.toHaveBeenCalled();
});

test("turning voice off while waiting for an answer stays silent", async () => {
  let answer;
  axios.get.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  const view = await start();
  toggleVoice();
  await hear(view, "a question");
  toggleVoice();
  await act(async () => answer({ data: { finalAnswer: "late" } }));
  expect(handleResp).toHaveBeenCalledTimes(1);
  expect(mockSpeech.finishSpeaking).toBeNull();
  expect(SpeechRecognition.startListening).not.toHaveBeenCalled();
});

test("does not send speech heard after voice mode is off", async () => {
  const view = await start();
  toggleVoice();
  toggleVoice();
  await hear(view, "private talk");
  expect(axios.get).not.toHaveBeenCalled();
});

test("shows one answer and no error when speech is unavailable", async () => {
  mockSpeech.ready = false;
  const view = await start();
  toggleVoice();
  await hear(view, "a question");
  await waitFor(() => expect(SpeechRecognition.startListening).toHaveBeenCalled());
  expect(handleResp).toHaveBeenCalledTimes(1);
  expect(handleResp).toHaveBeenCalledWith("a question", { finalAnswer: "answer" });
});

test("does not send an empty question", async () => {
  await start();
  fireEvent.change(screen.getByPlaceholderText(/ask DocuRAG/i), { target: { value: "   " } });
  fireEvent.click(screen.getByRole("button", { name: /^ask$/i }));
  expect(axios.get).not.toHaveBeenCalled();
});
