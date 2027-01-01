import React, { useState } from "react";
import axios from "axios"; // Import axios for HTTP requests
import { FileTextOutlined, InboxOutlined } from "@ant-design/icons";
import { Button, message, Upload } from "antd";
import { API_URL, apiHeaders } from "../utils/api";

const { Dragger } = Upload;

const SAMPLE_NAME = "data-breach-policy.pdf";
const SAMPLE_QUESTION =
  "What is our deadline for reporting a personal data breach to the regulator, and how does it compare with GDPR?";

const uploadToBackend = (file) => {
  const formData = new FormData();
  formData.append("file", file);
  return axios.post(`${API_URL}/upload`, formData, {
    headers: {
      "Content-Type": "multipart/form-data",
      ...apiHeaders(),
    },
  });
};

// Prefer the server's reason; without a response the server wasn't reached.
const failureReason = (error) =>
  error.response
    ? error.response.data?.error || error.message
    : process.env.NODE_ENV === "production"
      ? "Could not reach the server. Please try again."
      : "Could not reach the server. Is the backend running?";

const PdfUploader = ({ isUploading, setIsUploading, onSampleReady }) => {
  // The server keeps the previous document when a new upload fails.
  const [currentFile, setCurrentFile] = useState(null);
  const [fileList, setFileList] = useState([]);

  const handleUpload = async ({ file, onSuccess, onError }) => {
    setIsUploading(true);
    try {
      const response = await uploadToBackend(file);
      setCurrentFile(file.name);
      message.success(`${file.name} uploaded. You can ask questions now.`);
      onSuccess(response.data);
    } catch (error) {
      console.error("Error uploading file: ", error);
      const reason = failureReason(error);
      const stillUsing = currentFile ? ` Still using ${currentFile}.` : "";
      message.error(`${file.name}: ${reason}${stillUsing}`, 8);
      onError(new Error(reason));
    } finally {
      setIsUploading(false);
    }
  };

  const handleSample = async () => {
    setIsUploading(true);
    try {
      await axios.post(`${API_URL}/sample`, null, { headers: apiHeaders() });
      setCurrentFile(SAMPLE_NAME);
      setFileList([{ uid: "sample", name: SAMPLE_NAME, status: "done" }]);
      message.success("Sample document ready. Press ASK to try the suggested question.");
      onSampleReady(SAMPLE_QUESTION);
    } catch (error) {
      console.error("Error loading the sample: ", error);
      message.error(`Sample document: ${failureReason(error)}`, 8);
    } finally {
      setIsUploading(false);
    }
  };

  return (
    <>
      <Dragger
        name="file"
        accept=".pdf,application/pdf"
        multiple={false}
        maxCount={1}
        disabled={isUploading}
        customRequest={handleUpload}
        fileList={fileList}
        onChange={(info) => setFileList(info.fileList)}
      >
        <p className="ant-upload-drag-icon">
          <InboxOutlined />
        </p>
        <p className="ant-upload-text">
          Click or drag a PDF to this area to upload
        </p>
        <p className="ant-upload-hint">
          One PDF at a time; a new upload replaces the current one. Do not upload
          confidential files.
        </p>
      </Dragger>
      <div style={{ marginTop: "14px", textAlign: "center" }}>
        <Button icon={<FileTextOutlined />} disabled={isUploading} onClick={handleSample}>
          Try the sample document
        </Button>
      </div>
    </>
  );
};

export default PdfUploader;
