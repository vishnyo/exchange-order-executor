import { Request, Response, NextFunction } from "express";
import { logWithContext } from "src/services/logger/logger";
import { LogLevel } from "src/services/logger/logger.types";
import { getIsDemoTrading, getIsTestnet } from "src/utils/env";

/**
 * Check if an IP address matches a CIDR range or exact IP
 */
function ipMatches(ip: string, allowedIp: string): boolean {
  // Exact match
  if (ip === allowedIp) {
    return true;
  }

  // CIDR notation (e.g., 192.168.1.0/24)
  if (allowedIp.includes("/")) {
    const [network, prefixLength] = allowedIp.split("/");
    const prefix = parseInt(prefixLength, 10);

    // Convert IPs to numbers for comparison
    const ipToNumber = (ip: string): number => {
      return (
        ip
          .split(".")
          .reduce((acc, octet) => (acc << 8) + parseInt(octet, 10), 0) >>> 0
      );
    };

    const ipNum = ipToNumber(ip);
    const networkNum = ipToNumber(network);
    const mask = (0xffffffff << (32 - prefix)) >>> 0;

    return (ipNum & mask) === (networkNum & mask);
  }

  return false;
}

/**
 * IP filtering middleware
 * Allows requests only from IPs specified in ALLOWED_IPS environment variable
 * If ALLOWED_IPS is not set, all IPs are allowed (disabled filtering)
 * IP filtering is automatically disabled for demo and testnet environments
 */
export function ipFilteringMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  // Skip IP filtering for demo and testnet environments
  const isDemoTrading = getIsDemoTrading();
  const isTestnet = getIsTestnet();

  if (isDemoTrading || isTestnet) {
    return next();
  }

  const allowedIps = process.env.ALLOWED_IPS;

  // If no IP filtering is configured, allow all
  if (!allowedIps || allowedIps.trim() === "") {
    return next();
  }

  const clientIp = req.ip || req.socket.remoteAddress || "unknown";
  const allowedIpList = allowedIps.split(",").map((ip) => ip.trim());

  // Check if client IP matches any allowed IP or CIDR range
  const isAllowed = allowedIpList.some((allowedIp) =>
    ipMatches(clientIp, allowedIp)
  );

  if (!isAllowed) {
    logWithContext(LogLevel.Warn, "IP address not allowed", {
      ip: clientIp,
      allowedIps: allowedIpList,
      path: req.path,
    });

    res.status(403).json({
      status: "error",
      message: "Access denied: IP address not allowed",
    });
    return;
  }

  next();
}
