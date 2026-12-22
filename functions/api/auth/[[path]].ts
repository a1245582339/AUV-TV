import { type AuthRuntimeEnv, handleBetterAuthRequest } from '../../../shared/authEdgeCore';

interface PagesContext {
  request: Request;
  env: AuthRuntimeEnv;
}

export const onRequest = async (context: PagesContext): Promise<Response> => {
  return handleBetterAuthRequest(context.request, context.env?.DB, context.env || {});
};
