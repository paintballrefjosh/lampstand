import {
  BadGatewayException,
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
} from "@nestjs/common";
import {
  PERMISSIONS,
  lbClusterInputSchema,
  lbClusterUpdateSchema,
  lbNodeInputSchema,
  lbNodeUpdateSchema,
  lbProbeSchema,
  lbSettingsInputSchema,
} from "@lampstand/shared";
import { RequirePermissions } from "../../auth/permissions.decorator";
import { OperationalOnly } from "../../auth/operational-only.decorator";
import { SessionOnly } from "../../auth/session-only.decorator";
import { Audited } from "../../audit/audit.decorator";
import { CurrentUser, type AuthenticatedUser } from "../../auth/current-user.decorator";
import { outboundBlockedMessage } from "../../net/outbound";
import { CertificateMismatchError, NodeRequestError, probeCertificate } from "../net/pinned";
import { LoadBalancerNodes } from "./load-balancer-nodes.service";
import { LoadBalancerSettings } from "./load-balancer-settings.service";

const READ = PERMISSIONS.LOADBALANCERS_READ_ANY;
const ADMIN = PERMISSIONS.LOADBALANCERS_ADMIN;

/** Parses a request body with the shared schema; the 400 carries the field errors. */
function parseBody<T>(schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: { flatten: () => unknown } } }, body: unknown): T {
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
  return parsed.data;
}

/**
 * Load balancers, core (docs/load-balancers.md, the routes in packages/shared/src/schemas/load-balancer.ts): clusters,
 * nodes, the certificate probe and the module's settings. Reads need loadbalancers:read:any; changes need
 * loadbalancers:admin. Anything that sets a node's address, user name, password or certificate fingerprint is
 * session-only, so a leaked API token cannot point the dashboard at a new node or swap its pinned certificate. Routes that
 * change a node are operational (a token must have the operational level for them).
 */
@Controller("load-balancers")
export class LoadBalancersController {
  constructor(
    private readonly nodes: LoadBalancerNodes,
    private readonly settings: LoadBalancerSettings,
  ) {}

  @Get("clusters")
  @RequirePermissions(READ)
  listClusters() {
    return this.nodes.listClusters();
  }

  @Get("clusters/:id")
  @RequirePermissions(READ)
  getCluster(@Param("id", ParseUUIDPipe) id: string) {
    return this.nodes.getCluster(id);
  }

  @Post("clusters")
  @RequirePermissions(ADMIN)
  @Audited({ action: "loadbalancers.cluster.create", resourceType: "loadbalancer_cluster" })
  createCluster(@Body() body: unknown) {
    return this.nodes.createCluster(parseBody(lbClusterInputSchema, body));
  }

  @Patch("clusters/:id")
  @RequirePermissions(ADMIN)
  @Audited({ action: "loadbalancers.cluster.update", resourceType: "loadbalancer_cluster" })
  updateCluster(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.nodes.updateCluster(id, parseBody(lbClusterUpdateSchema, body));
  }

  /** Its nodes go with it. */
  @Delete("clusters/:id")
  @RequirePermissions(ADMIN)
  @Audited({ action: "loadbalancers.cluster.delete", resourceType: "loadbalancer_cluster" })
  deleteCluster(@Param("id", ParseUUIDPipe) id: string) {
    return this.nodes.deleteCluster(id);
  }

  /** The certificate a node presents, from its TLS handshake only (sends no request and no credentials). */
  @Post("probe-certificate")
  @OperationalOnly()
  @RequirePermissions(ADMIN)
  async probe(@Body() body: unknown) {
    const input = parseBody(lbProbeSchema, body);
    try {
      return await probeCertificate(input.apiUrl);
    } catch (err) {
      const blocked = outboundBlockedMessage(err);
      if (blocked) throw new BadRequestException(blocked);
      if (err instanceof NodeRequestError || err instanceof CertificateMismatchError) throw new BadGatewayException(err.message);
      throw new BadGatewayException(`The node could not be reached: ${(err as Error).message}`);
    }
  }

  @Post("clusters/:id/nodes")
  @SessionOnly()
  @OperationalOnly()
  @RequirePermissions(ADMIN)
  @Audited({ action: "loadbalancers.node.create", resourceType: "loadbalancer_node" })
  createNode(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.nodes.createNode(id, parseBody(lbNodeInputSchema, body));
  }

  @Patch("nodes/:nodeId")
  @SessionOnly()
  @OperationalOnly()
  @RequirePermissions(ADMIN)
  @Audited({ action: "loadbalancers.node.update", resourceType: "loadbalancer_node" })
  updateNode(@Param("nodeId", ParseUUIDPipe) nodeId: string, @Body() body: unknown) {
    return this.nodes.updateNode(nodeId, parseBody(lbNodeUpdateSchema, body));
  }

  @Delete("nodes/:nodeId")
  @OperationalOnly()
  @RequirePermissions(ADMIN)
  @Audited({ action: "loadbalancers.node.delete", resourceType: "loadbalancer_node" })
  deleteNode(@Param("nodeId", ParseUUIDPipe) nodeId: string) {
    return this.nodes.deleteNode(nodeId);
  }

  @Get("settings")
  @RequirePermissions(ADMIN)
  getSettings() {
    return this.settings.read();
  }

  @Put("settings")
  @SessionOnly()
  @RequirePermissions(ADMIN)
  @Audited({ action: "loadbalancers.settings.update", resourceType: "loadbalancer_settings" })
  putSettings(@Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    return this.settings.write(parseBody(lbSettingsInputSchema, body), user.id);
  }
}
