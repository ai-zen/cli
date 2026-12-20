import { factoryDocuments } from "@ai-zen/agents-sdk";

const FACTORY = factoryDocuments().config;

export function isCatalogEndpoint(endpointId: string | undefined): boolean {
  if (endpointId === undefined) return false;
  return FACTORY.endpoints.some((endpoint) => endpoint.id === endpointId);
}

export function isFactoryImageModel(modelId: string): boolean {
  return FACTORY.imageModels.some((model) => model.id === modelId);
}
