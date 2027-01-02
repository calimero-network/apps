import { useEffect, useState } from "react";
import styled from "styled-components";
import { getContextId, setContextId, setContextIdentity as setExecutorPublicKey } from "../../api/calimero";
import type { ResponseData } from "../../api/types";
import {
  nodeApi as apiClientNode,
  type LegacyFetchContextIdentitiesResponse as FetchContextIdentitiesResponse,
} from "../../api/meroJsClient";
import { ContextApiDataSource } from "../../api/dataSource/nodeApiDataSource";
import type { ContextInfo } from "../../api/nodeApi";
import { getContextIdFromUrl } from "../../constants/config";

const Container = styled.div`
  padding: 1rem;
`;

const Section = styled.div`
  margin-bottom: 1.5rem;
`;

const Label = styled.label`
  display: block;
  color: var(--glass-ink-2);
  font-size: 0.875rem;
  font-weight: 500;
  margin-bottom: 0.5rem;
`;

const Select = styled.select`
  width: 100%;
  padding: 0.75rem;
  background: color-mix(in srgb, var(--glass-ink) 5%, transparent);
  border: 1px solid color-mix(in srgb, var(--glass-ink) 10%, transparent);
  border-radius: 8px;
  color: var(--glass-ink);
  font-size: 0.875rem;
  cursor: pointer;
  transition: all 0.2s ease;

  &:hover {
    background: color-mix(in srgb, var(--glass-ink) 8%, transparent);
    border-color: color-mix(in srgb, var(--glass-ink) 20%, transparent);
  }

  &:focus {
    outline: none;
    border-color: var(--chat-violet);
    background: color-mix(in srgb, var(--glass-ink) 8%, transparent);
  }

  &:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  option {
    background: var(--glass-surface-solid);
    color: var(--glass-ink);
  }
`;

const CurrentContextInfo = styled.div`
  padding: 1rem;
  background: rgba(124, 58, 237, 0.1);
  border: 1px solid rgba(124, 58, 237, 0.3);
  border-radius: 8px;
  margin-bottom: 1rem;
`;

const InfoRow = styled.div`
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 0.5rem;

  &:last-child {
    margin-bottom: 0;
  }
`;

const InfoLabel = styled.span`
  color: var(--glass-ink-2);
  font-size: 0.8rem;
`;

const InfoValue = styled.span`
  color: var(--glass-ink);
  font-size: 0.8rem;
  font-family: monospace;
  word-break: break-all;
  max-width: 60%;
  text-align: right;
`;

const Button = styled.button`
  width: 100%;
  padding: 0.75rem;
  background: var(--glass-primary);
  color: var(--glass-on-primary);
  border: none;
  border-radius: var(--glass-radius-control);
  font-size: 0.875rem;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.2s ease;

  &:hover:not(:disabled) {
    background: var(--glass-ink-2);
    transform: translateY(-1px);
  }

  &:active:not(:disabled) {
    transform: translateY(0);
  }

  &:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
`;

const ErrorMessage = styled.div`
  padding: 0.75rem;
  background: rgba(239, 68, 68, 0.1);
  border: 1px solid rgba(239, 68, 68, 0.3);
  border-radius: 8px;
  color: var(--glass-bad-ink);
  font-size: 0.875rem;
  margin-bottom: 1rem;
`;

const LoadingMessage = styled.div`
  padding: 0.75rem;
  background: rgba(59, 130, 246, 0.1);
  border: 1px solid rgba(59, 130, 246, 0.3);
  border-radius: 8px;
  color: var(--glass-accent);
  font-size: 0.875rem;
  text-align: center;
`;

const SuccessMessage = styled.div`
  padding: 0.75rem;
  background: rgba(34, 197, 94, 0.1);
  border: 1px solid rgba(34, 197, 94, 0.3);
  border-radius: 8px;
  color: var(--glass-good-ink);
  font-size: 0.875rem;
  margin-bottom: 1rem;
`;

const Note = styled.p`
  color: var(--glass-muted);
  font-size: 0.75rem;
  margin-top: 0.5rem;
  margin-bottom: 0;
  font-style: italic;
`;

export default function ContextSwitcher() {
  const [contexts, setContexts] = useState<ContextInfo[]>([]);
  const [selectedContextId, setSelectedContextId] = useState<string>("");
  const [currentContextId, setCurrentContextId] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>("");
  const [success, setSuccess] = useState<string>("");

  useEffect(() => {
    const currentId = getContextId() || getContextIdFromUrl() || "";
    setCurrentContextId(currentId);
    setSelectedContextId(currentId);
    fetchContexts();
  }, []);

  const fetchContexts = async () => {
    setLoading(true);
    setError("");
    try {
      const nodeApi = new ContextApiDataSource();
      const response = await nodeApi.listContexts();
      if (response.data) {
        setContexts(response.data);
      } else if (response.error) {
        setError(response.error.message || "Failed to fetch contexts");
      }
    } catch (err) {
      setError("Failed to fetch contexts from node");
      console.error("Error fetching contexts:", err);
    } finally {
      setLoading(false);
    }
  };

  const handleContextSwitch = async () => {
    if (!selectedContextId) {
      setError("Please select a context");
      return;
    }

    if (selectedContextId === currentContextId) {
      setError("This context is already active");
      return;
    }

    setLoading(true);
    setError("");
    setSuccess("");

    try {
      // First, fetch the identity for the new context
      const contextIdentityResponse: ResponseData<FetchContextIdentitiesResponse> =
        await apiClientNode.fetchContextIdentities(selectedContextId);

      const identities = contextIdentityResponse.data?.data?.identities;
      if (!identities || identities.length === 0) {
        setError(
          "You are not a member of this context. Please join the context first.",
        );
        setLoading(false);
        return;
      }

      const contextIdentity = identities[0];

      // Now update both context and identity
      setContextId(selectedContextId);
      setExecutorPublicKey(contextIdentity);

      setSuccess(
        `Switched to context: ${selectedContextId.substring(0, 8)}...`,
      );

      // Reload the page after a short delay to apply the new context
      setTimeout(() => {
        window.location.reload();
      }, 1500);
    } catch (err) {
      console.error("Error switching context:", err);
      setError(
        "Failed to switch context. You may not be a member of this context.",
      );
      setLoading(false);
    }
  };

  const currentContext = contexts.find(
    (ctx) => ctx.contextId === currentContextId,
  );

  return (
    <Container>
      <CurrentContextInfo>
        <InfoRow>
          <InfoLabel>Current Context ID:</InfoLabel>
          <InfoValue>{currentContextId}</InfoValue>
        </InfoRow>
        {currentContext && (
          <>
            <InfoRow>
              <InfoLabel>Application ID:</InfoLabel>
              <InfoValue>
                {currentContext.applicationId.substring(0, 8)}...
              </InfoValue>
            </InfoRow>
            <InfoRow>
              <InfoLabel>Status:</InfoLabel>
              <InfoValue>
                {currentContext.rootHash !== "11111111111111111111111111111111"
                  ? "Synced"
                  : "Not Synced"}
              </InfoValue>
            </InfoRow>
          </>
        )}
      </CurrentContextInfo>

      {error && <ErrorMessage>{error}</ErrorMessage>}
      {success && <SuccessMessage>{success}</SuccessMessage>}

      {loading ? (
        <LoadingMessage>Loading context...</LoadingMessage>
      ) : (
        <>
          <Section>
            <Label htmlFor="context-select">Available Contexts</Label>
            <Select
              id="context-select"
              value={selectedContextId}
              onChange={(e) => {
                setSelectedContextId(e.target.value);
                setError("");
                setSuccess("");
              }}
              disabled={contexts.length === 0}
            >
              <option value="">Select a context...</option>
              {contexts.map((context) => (
                <option key={context.contextId} value={context.contextId}>
                  {context.contextId}
                  {context.contextId === currentContextId ? " (current)" : ""}
                </option>
              ))}
            </Select>
            <Note>
              {contexts.length === 0
                ? "No contexts found on this node"
                : `${contexts.length} context${contexts.length !== 1 ? "s" : ""} available`}
            </Note>
          </Section>

          <Button
            onClick={handleContextSwitch}
            disabled={
              !selectedContextId ||
              selectedContextId === currentContextId ||
              loading
            }
          >
            Switch Context
          </Button>
          <Note style={{ marginTop: "0.5rem", textAlign: "center" }}>
            ⚠️ Switching context will reload the page
          </Note>
        </>
      )}
    </Container>
  );
}
