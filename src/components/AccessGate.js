import React, { useEffect, useState } from "react";
import axios from "axios";
import { Alert, Button, Input, Modal } from "antd";
import { API_URL, apiHeaders, saveAccessCode } from "../utils/api";

// Asks for the access code when the server requires one. Without one, as in
// local use, nothing is shown.
const AccessGate = () => {
  const [locked, setLocked] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [isChecking, setIsChecking] = useState(false);

  useEffect(() => {
    axios.get(`${API_URL}/access`, { headers: apiHeaders() }).catch((err) => {
      if ([401, 429].includes(err.response?.status)) setLocked(true);
    });
  }, []);

  const submit = async () => {
    if (!code.trim() || isChecking) return;
    saveAccessCode(code.trim());
    setIsChecking(true);
    setError("");
    try {
      await axios.get(`${API_URL}/access`, { headers: apiHeaders() });
      setLocked(false);
    } catch (err) {
      setError(err.response?.data?.error || "Could not reach the server. Please try again.");
    } finally {
      setIsChecking(false);
    }
  };

  return (
    <Modal
      className="access-gate"
      open={locked}
      title="Welcome to DocuRAG"
      closable={false}
      keyboard={false}
      maskClosable={false}
      centered
      width={400}
      footer={
        <Button type="primary" block size="large" loading={isChecking} onClick={submit}>
          Open demo
        </Button>
      }
    >
      <p>Enter the access code you received.</p>
      <Input.Password
        aria-label="Access code"
        size="large"
        autoFocus
        value={code}
        onChange={(e) => setCode(e.target.value)}
        onPressEnter={submit}
      />
      {error && <Alert type="error" showIcon message={error} style={{ marginTop: 12 }} />}
    </Modal>
  );
};

export default AccessGate;
