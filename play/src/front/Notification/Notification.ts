export const defaultOptions = {
    icon: "/static/images/1122/favicon.png",
    image: "/static/images/1122/1122-logo.png",
    badge: "/static/images/1122/favicon.png",
};

export interface NotificationWA {
    sendNotification: () => Promise<void>;
}

export const TIME_NOTIFYING_MILLISECOND = 10000;
