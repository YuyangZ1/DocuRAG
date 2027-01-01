import React, { useState, useEffect, useRef } from "react";
import axios from "axios";
import { Button, Input } from "antd";
import { AudioOutlined } from "@ant-design/icons";
import SpeechRecognition, {
  useSpeechRecognition,
} from "react-speech-recognition";
import Speech from "speak-tts";
import { API_URL, apiHeaders } from "../utils/api";

const { Search } = Input;

const searchContainer = {
  display: "flex",
  justifyContent: "center",
};

const ChatComponent = (props) => {
  const { handleResp, isLoading, setIsLoading, isUploading, suggestion } = props;
  // Define a state variable to keep track of the search value
  const [searchValue, setSearchValue] = useState("");

  // Fill in the sample document's question, ready to send.
  useEffect(() => {
    if (suggestion) setSearchValue(suggestion.text);
  }, [suggestion]);

  const [isChatModeOn, setIsChatModeOn] = useState(false);
  // Same value as isChatModeOn, for callbacks that finish later (an answer
  // arriving, speech ending) and must see whether voice mode is still on.
  const voiceOn = useRef(false);
  const [isRecording, setIsRecording] = useState(false);
  const [speech, setSpeech] = useState();

  const {
    transcript,
    listening,
    resetTranscript,
  } = useSpeechRecognition();

  useEffect(() => {
    const initialized_speech = new Speech();
    initialized_speech
      .init({
        volume: 1,
        lang: "en-US",
        rate: 1,
        pitch: 1,
        voice: "Google US English",
        splitSentences: false,
      })
      .then((data) => {
        // The "data" object contains the list of available voices and the voice synthesis params
        console.log("Speech is ready, voices are available", data);
        setSpeech(initialized_speech);
      })
      .catch((e) => {
        console.error("An error occured while initializing : ", e);
      });
  }, []);

  useEffect(() => {
    if (voiceOn.current && !listening && Boolean(transcript)) {
      (async () => await onSearch(transcript))();
      setIsRecording(false);
    }
    // Runs when speech ends; onSearch is recreated on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listening, transcript]);

  const talk = (what2say) => {
    // Speech can be unavailable (still loading, or not supported by the
    // browser). The answer is on screen, so just carry on listening.
    if (!speech) {
      userStartConvo();
      return;
    }
    speech
      .speak({
        text: what2say,
        queue: false, // current speech will be interrupted,
        listeners: {
          onstart: () => {
            console.log("Start utterance");
          },
          onend: () => {
            console.log("End utterance");
          },
          onresume: () => {
            console.log("Resume utterance");
          },
          onboundary: (event) => {
            console.log(
              event.name +
                " boundary reached after " +
                event.elapsedTime +
                " milliseconds.",
            );
          },
        },
      })
      .then(() => {
        // if everyting went well, start listening again
        console.log("Success !");
        userStartConvo();
      })
      .catch((e) => {
        console.error("An error occurred :", e);
      });
  };

  const userStartConvo = () => {
    // Never reopen the microphone after the user has turned voice mode off.
    if (!voiceOn.current) return;
    SpeechRecognition.startListening();
    setIsRecording(true);
    resetTranscript();
  };

  const chatModeClickHandler = () => {
    voiceOn.current = !voiceOn.current;
    setIsChatModeOn(voiceOn.current);
    setIsRecording(false);
    // Abort rather than stop: stopping can still deliver what was heard so far.
    SpeechRecognition.abortListening();
    if (!voiceOn.current) speech?.cancel();

    resetTranscript();
  };

  const recordingClickHandler = () => {
    if (isRecording) {
      setIsRecording(false);
      SpeechRecognition.stopListening();

      resetTranscript();
    } else {
      setIsRecording(true);
      SpeechRecognition.startListening();
    }
  };

  const onSearch = async (input) => {
    const question = input.trim();
    // While a new PDF is being processed the server still has the old one.
    if (!question || isUploading) return;

    // Clear the search input
    setSearchValue("");
    setIsLoading(true);

    try {
      const response = await axios.get(`${API_URL}/chat`, {
        params: {
          question,
        },
        headers: apiHeaders(),
      });
      handleResp(question, response.data);
      if (voiceOn.current) {
        // Voice mode reads the hybrid-ranked final answer, not a raw candidate.
        talk(response.data?.finalAnswer || response.data?.ragAnswer);
      }
    } catch (error) {
      console.error(`Error: ${error}`);
      // RenderQA shows answer.error: prefer the server's reason, and fall back
      // to the network error when the server never responded.
      handleResp(question, {
        error: error.response?.data?.error || error.message,
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleChange = (e) => {
    // Update searchValue state when the user types in the input box
    setSearchValue(e.target.value);
  };

  return (
    <div style={{ ...searchContainer, alignItems: "center", gap: "8px" }}>
      {!isChatModeOn && (
        <>
          <span
            style={{
              color: "#22d3ee",
              fontFamily: "JetBrains Mono, monospace",
              fontSize: "14px",
              fontWeight: 600,
              userSelect: "none",
              marginRight: "-4px",
            }}
          >
            ›
          </span>
          <Search
            placeholder={
              isUploading ? "processing your PDF…" : "ask DocuRAG anything…"
            }
            disabled={isUploading}
            enterButton="ASK"
            size="large"
            onSearch={onSearch}
            loading={isLoading}
            value={searchValue}
            onChange={handleChange}
          />
        </>
      )}
      <Button
        type={isChatModeOn ? undefined : "default"}
        size="large"
        danger={isChatModeOn}
        onClick={chatModeClickHandler}
      >
        {isChatModeOn ? "● VOICE ON" : "VOICE"}
      </Button>
      {isChatModeOn && (
        <Button
          type="primary"
          icon={<AudioOutlined />}
          size="large"
          danger={isRecording}
          disabled={isUploading}
          onClick={recordingClickHandler}
        >
          {isRecording ? "● REC" : "TAP TO TALK"}
        </Button>
      )}
    </div>
  );
};

export default ChatComponent;
