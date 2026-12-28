import { factoryDocuments } from "@ai-zen/agents-sdk";

const FACTORY = factoryDocuments().models;

export function isCatalogEndpoint(endpoint_id: string | undefined): boolean {
  if (endpoint_id === undefined) return false;
  return FACTORY.endpoints.some((endpoint) => endpoint.id === endpoint_id);
}

export function isFactoryImageModel(model_id: string): boolean {
  return FACTORY.image_models.some((model) => model.id === model_id);
}
