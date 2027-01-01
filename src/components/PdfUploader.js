import React, { useRef } from "react";
import axios from "axios"; // Import axios for HTTP requests
import { InboxOutlined } from "@ant-design/icons";
import { message, Upload } from "antd";
import { getSessionId } from "../utils/session";

const { Dragger } = Upload;

const DOMAIN = "http://localhost:5001";

const uploadToBackend = (file) => {
  const formData = new FormData();
  formData.append("file", file);
  return axios.post(`${DOMAIN}/upload`, formData, {
    headers: {
      "Content-Type": "multipart/form-data",
      "X-Session-Id": getSessionId(),
    },
  });
};

// Prefer the server's reason; without a response the server wasn't reached.
const failureReason = (error) =>
  error.response
    ? error.response.data?.error || error.message
    : "Could not reach the server. Is the backend running?";

const PdfUploader = ({ isUploading, setIsUploading }) => {
  // The server keeps the previous document when a new upload fails.
  const currentFile = useRef(null);

  const handleUpload = async ({ file, onSuccess, onError }) => {
    setIsUploading(true);
    try {
      const response = await uploadToBackend(file);
      currentFile.current = file.name;
      message.success(`${file.name} uploaded. You can ask questions now.`);
      onSuccess(response.data);
    } catch (error) {
      console.error("Error uploading file: ", error);
      const reason = failureReason(error);
      const stillUsing = currentFile.current
        ? ` Still using ${currentFile.current}.`
        : "";
      message.error(`${file.name}: ${reason}${stillUsing}`, 8);
      onError(new Error(reason));
    } finally {
      setIsUploading(false);
    }
  };

  return (
    <Dragger
      name="file"
      accept=".pdf,application/pdf"
      multiple={false}
      maxCount={1}
      disabled={isUploading}
      customRequest={handleUpload}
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
  );
};

export default PdfUploader;
