import {
    Injectable,
    UnauthorizedException,
} from '@nestjs/common';

import {
    PassportStrategy,
} from '@nestjs/passport';

import {
    ExtractJwt,
    Strategy,
} from 'passport-jwt';

import { PrismaService } from '../../prisma/prisma.service.js';
import { Request } from 'express';

@Injectable()
export class JwtStrategy
    extends PassportStrategy(Strategy) {

    constructor(
        private readonly prisma: PrismaService
    ) {
        super({
            /*
             *  
             *
             * Authorization header আর ব্যবহার করা হবে না।
             *
             * Access token HttpOnly cookie থেকে নেওয়া হবে।
             */
            jwtFromRequest:
                ExtractJwt.fromExtractors([
                    (request: Request) => {
                        return request?.cookies
                            ?.accessToken || null;
                    },
                ]),

            ignoreExpiration: false,

            secretOrKey:
                process.env.JWT_SECRET!,
        });
    }

    // Performance: ager moto proti request e DB theke user ana hoy na.
    // Token er signature + expiry (10 min) ei jothesto. Note/notebook API shudhu user.id use kore.
    // Role/name dorkar hole (admin route, /auth/profile) shei jayga nije DB theke ane.
    validate(
        payload: {
            sub: string;
            email: string;
        }
    ) {
        return {
            id: payload.sub,
            email: payload.email,
        };
    }

}