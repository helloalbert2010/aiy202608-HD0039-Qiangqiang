package com.myarchive.mobile;

import android.util.Base64;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;

import javax.net.ssl.HttpsURLConnection;

final class ArchiveProxy {
    private static final String SITE = "https://www.my-archive.top";
    private static final int REQUEST_LIMIT = 4_000_000;
    private static final int RESPONSE_LIMIT = 16_000_000;

    static Response post(String target, String code, String mimeType, String payload) throws IOException {
        String path;
        if ("cloud".equals(target)) path = "/api/archive-cloud";
        else if ("ai".equals(target)) path = "/api/archive-ai";
        else return new Response(400, "");
        if (code.isEmpty()) return new Response(401, "");
        if (payload.length() > ((REQUEST_LIMIT + 2) / 3) * 4) return new Response(413, "");
        byte[] body = Base64.decode(payload, Base64.NO_WRAP);
        if (body.length > REQUEST_LIMIT) return new Response(413, "");
        if (!"application/json".equals(mimeType)
                && !(target.equals("ai") && mimeType.matches("multipart/form-data; boundary=[A-Za-z0-9_-]{1,70}"))) {
            return new Response(400, "");
        }

        HttpsURLConnection connection = (HttpsURLConnection) new URL(SITE + path).openConnection();
        connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(12_000);
        connection.setReadTimeout(50_000);
        connection.setRequestMethod("POST");
        connection.setRequestProperty("Content-Type", mimeType);
        connection.setRequestProperty("Authorization", "Bearer " + code);
        connection.setDoOutput(true);
        connection.setFixedLengthStreamingMode(body.length);
        try {
            try (OutputStream output = connection.getOutputStream()) {
                output.write(body);
            }
            int status = connection.getResponseCode();
            try (InputStream input = status >= 400 ? connection.getErrorStream() : connection.getInputStream()) {
                if (input == null) return new Response(status, "");
                ByteArrayOutputStream response = new ByteArrayOutputStream();
                byte[] buffer = new byte[8192];
                for (int count; (count = input.read(buffer)) != -1;) {
                    if (response.size() + count > RESPONSE_LIMIT) return new Response(502, "");
                    response.write(buffer, 0, count);
                }
                return new Response(status, new String(response.toByteArray(), StandardCharsets.UTF_8));
            }
        } finally {
            connection.disconnect();
        }
    }

    static final class Response {
        final int status;
        final String body;

        Response(int status, String body) {
            this.status = status;
            this.body = body;
        }
    }
}
