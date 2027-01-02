import { type AuthRuntimeEnv } from '../../../shared/authEdgeCore';
import { handlePairRelayRequest } from '../../../shared/pairRelayEdgeCore';

interface PagesContext {
  request: Request;
  env: AuthRuntimeEnv;
}

export const onRequest = async (context: PagesContext): Promise<Response> => {
  return handlePairRelayRequest(context.request, context.env?.DB);
};
