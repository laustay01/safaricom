import React from 'react';
import './glean-volatilities.scss';

const GLEAN_VOLATILITIES_URL = 'https://gleanvolatilities.com/';

const GleanVolatilities: React.FC = () => (
    <div className='glean-volatilities'>
        <iframe
            title='Glean Volatilities'
            src={GLEAN_VOLATILITIES_URL}
            className='glean-volatilities__frame'
            allow='clipboard-read; clipboard-write; fullscreen'
        />
    </div>
);

export default GleanVolatilities;
