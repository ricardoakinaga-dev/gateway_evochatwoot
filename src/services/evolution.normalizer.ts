export class EvolutionNormalizer {
    static normalize(payload: any): {
        instance: string;
        messageId: string;
        remoteJid: string;
        type: string;
        text: string;
        fromMe: boolean;
        timestamp: number;
        pushName: string;
    } | null {
        // Supports Evolution v2 webhook structure
        // Payload usually has: { type: 'messages-upsert', data: { ... } } or direct message object

        // Safety check for basic fields
        const data = payload.data || payload; // Sometimes wrapped in data

        if (!data) return null;

        const instance = payload.instance || payload.sender || 'unknown';

        // Evolution v2 structure
        const key = data.key || {};
        const messageId = key.id;
        const remoteJid = key.remoteJid;
        const fromMe = key.fromMe || false;
        const pushName = data.pushName || '';
        const timestamp = data.messageTimestamp || Date.now() / 1000;

        if (!messageId || !remoteJid) return null;

        // Determine type and content
        let type = 'unknown';
        let text = '';

        if (data.message) {
            if (data.message.conversation) {
                type = 'text';
                text = data.message.conversation;
            } else if (data.message.extendedTextMessage) {
                type = 'text';
                text = data.message.extendedTextMessage.text;
            } else if (data.message.imageMessage) {
                type = 'image';
                text = data.message.imageMessage.caption || '';
            } else if (data.message.audioMessage) {
                type = 'audio';
            } else {
                type = Object.keys(data.message)[0] || 'unknown';
            }
        }

        return {
            instance,
            messageId,
            remoteJid,
            type,
            text,
            fromMe,
            timestamp: typeof timestamp === 'number' ? timestamp * 1000 : Date.now(), // Normalize to MS
            pushName
        };
    }
}
