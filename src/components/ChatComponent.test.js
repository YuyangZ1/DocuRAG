import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import axios from "axios";
import ChatComponent from "./ChatComponent";
import RenderQA from "./RenderQA";

jest.mock("axios", () => ({ __esModule: true, default: { get: jest.fn() } }));
jest.mock("../utils/session", () => ({ getSessionId: () => "test-session" }));
jest.mock("speak-tts", () => ({
  __esModule: true,
  default: function Speech() {
    this.init = () => Promise.resolve({});
  },
}));
jest.mock("react-speech-recognition", () => ({
  __esModule: true,
  default: { startListening: () => {}, stopListening: () => {} },
  useSpeechRecognition: () => ({
    transcript: "",
    listening: false,
    resetTranscript: () => {},
  }),
}));

function Chat() {
  const [conversation, setConversation] = useState([]);
  const [isLoading, setIsLoading] = useState(false);
  return (
    <>
      <RenderQA conversation={conversation} isLoading={isLoading} />
      <ChatComponent
        handleResp={(question, answer) =>
          setConversation((prev) => [...prev, { question, answer }])
        }
        isLoading={isLoading}
        setIsLoading={setIsLoading}
      />
    </>
  );
}

function ask(question) {
  render(<Chat />);
  fireEvent.change(screen.getByPlaceholderText(/ask DocuRAG/i), {
    target: { value: question },
  });
  fireEvent.click(screen.getByRole("button", { name: /^ask$/i }));
}

test("shows the server's reason when a question fails", async () => {
  axios.get.mockRejectedValue(
    Object.assign(new Error("Request failed with status code 400"), {
      response: { data: { error: "No document uploaded yet" } },
    }),
  );
  ask("What is an MVP?");
  expect(await screen.findByText(/error: No document uploaded yet/)).toBeTruthy();
});

test("shows the network error when the server is unreachable", async () => {
  axios.get.mockRejectedValue(new Error("Network Error"));
  ask("What is an MVP?");
  expect(await screen.findByText(/error: Network Error/)).toBeTruthy();
});
