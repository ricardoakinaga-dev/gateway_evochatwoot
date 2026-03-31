export function getWebhookSecret(headers: Record<string, any>): { secret?: string, source?: string } {
    // 1. x-cvg-webhook-secret
    if (headers['x-cvg-webhook-secret']) {
        return { secret: headers['x-cvg-webhook-secret'], source: 'x-cvg-webhook-secret' };
    }

    // 2. apikey
    if (headers['apikey']) {
        return { secret: headers['apikey'], source: 'apikey' };
    }

    // 3. x-api-key
    if (headers['x-api-key']) {
        return { secret: headers['x-api-key'], source: 'x-api-key' };
    }

    // 4. Authorization
    if (headers['authorization']) {
        const auth = headers['authorization'];
        if (auth.startsWith('Bearer ')) {
            return { secret: auth.substring(7), source: 'authorization' };
        }
        return { secret: auth, source: 'authorization' }; // Support raw token in Auth header too if needed
    }

    return {};
}

export function maskSecret(secret?: string): string {
    if (!secret) return 'undefined';
    if (secret.length <= 8) return '****';
    return secret.substring(0, 4) + '***' + secret.substring(secret.length - 4);
}
